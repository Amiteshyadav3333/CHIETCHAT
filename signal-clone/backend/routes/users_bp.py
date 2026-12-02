from flask import Blueprint, jsonify, request
from sqlalchemy import or_
from werkzeug.utils import secure_filename
import json
import secrets
from models import db, User, PendingRegistration, Block, Follow, ProfileFollowRequest, ProfileAudienceAvatar, Notification, Chat, ChatParticipant, Message, Reel, SocialPost
from extensions import socketio
from utils import (
    get_current_user_id, get_contact_user_ids, serialize_user, get_json_data,
    normalize_phone, is_valid_phone, add_contact, upload_to_cloudinary,
    emit_to_user_chat_contacts, has_contact, create_notification, iso_utc, utc_now,
    queue_media_deletion, process_media_deletion_task, find_direct_chat,
    MediaStorageUnavailable,
)
from content_moderation import ModerationUnavailable, reject_adult_content

users_bp = Blueprint('users_bp', __name__)


@users_bp.route('/api/search', methods=['GET'])
def global_search():
    """Search public app content without exposing phone numbers or private chats."""
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    query = str(request.args.get('q') or '').strip()[:80]
    if len(query) < 2:
        return jsonify({"users": [], "reels": [], "posts": [], "communities": []})

    pattern = f"%{query}%"
    users = User.query.filter(
        User.id != user_id,
        or_(User.username.ilike(pattern), User.platform_id.ilike(pattern))
    ).order_by(User.username.asc()).limit(8).all()

    reels = Reel.query.join(User, Reel.user_id == User.id).filter(
        or_(Reel.caption.ilike(pattern), Reel.category.ilike(pattern), Reel.music_name.ilike(pattern), User.username.ilike(pattern), User.platform_id.ilike(pattern))
    ).order_by(Reel.created_at.desc()).limit(8).all()

    follows = db.select(Follow.followed_id).where(Follow.follower_id == user_id)
    blocked = Block.query.filter(or_(Block.blocker_id == user_id, Block.blocked_id == user_id))
    blocked_ids = {item.blocked_id if item.blocker_id == user_id else item.blocker_id for item in blocked}
    posts = SocialPost.query.join(User, SocialPost.user_id == User.id).filter(
        or_(User.is_profile_private.is_(False), User.id == user_id, User.id.in_(follows)),
        User.id.notin_(blocked_ids),
        SocialPost.channel_id.is_(None),
        SocialPost.retweet_of_id.is_(None),
        or_(SocialPost.caption.ilike(pattern), SocialPost.article_title.ilike(pattern), SocialPost.title.ilike(pattern), SocialPost.link_url.ilike(pattern))
    ).order_by(SocialPost.created_at.desc()).limit(8).all()

    public_groups = Chat.query.filter(
        Chat.is_group.is_(True), Chat.is_public.is_(True),
        or_(Chat.name.ilike(pattern), Chat.description.ilike(pattern), Chat.group_username.ilike(pattern))
    ).order_by(Chat.name.asc()).limit(6).all()
    from routes.reels_bp import serialize_reel
    from routes.social_bp import serialize_post

    return jsonify({
        "users": [{
            "id": item.id,
            "username": item.username,
            "avatar": serialize_user(item, viewer_id=user_id).get('avatar'),
            "platformId": item.platform_id,
            "bio": item.bio or "",
            "type": "user",
        } for item in users],
        "reels": [serialize_reel(item, user_id) for item in reels],
        "posts": [serialize_post(item, user_id) for item in posts],
        "communities": [
            {"id": item.id, "name": item.name or "Community", "description": item.description or "", "avatar": item.avatar, "type": "group", "username": item.group_username}
            for item in public_groups
        ],
    })

ALLOWED_AVATAR_EXTENSIONS = {'jpg', 'jpeg', 'png', 'gif', 'webp'}

def ensure_referral_code(user):
    if user.referral_code:
        return user.referral_code
    while True:
        code = f"CH{secrets.token_hex(4).upper()}"
        if not User.query.filter_by(referral_code=code).first():
            user.referral_code = code
            return code

def premium_referral_payload(user):
    count = User.query.filter_by(referred_by_id=user.id, email_verified=True).count()
    return {
        "referralCode": ensure_referral_code(user), "verifiedReferrals": count,
        "goal": 7, "remaining": max(0, 7 - count), "isPremium": bool(user.is_premium),
        "unlockedAt": iso_utc(user.premium_unlocked_at),
    }


@users_bp.route('/api/user/link-phone', methods=['POST'])
def link_phone():
    """Link a discoverable phone number after phone-free Google onboarding."""
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"error": "User not found"}), 404
    phone = normalize_phone(get_json_data().get('phone'))
    if not is_valid_phone(phone):
        return jsonify({"error": "Phone number must be exactly 10 digits"}), 400
    if user.phone and not str(user.phone).startswith('google:'):
        if user.phone == phone:
            return jsonify({"message": "Phone number is already linked", "user": serialize_user(user, viewer_id=user.id)}), 200
        return jsonify({"error": "A different phone number is already linked to this account"}), 409
    existing = User.query.filter(User.phone == phone, User.id != user_id).first()
    if existing or PendingRegistration.query.filter_by(phone=phone).first():
        return jsonify({"error": "This phone number is unavailable"}), 409
    user.phone = phone
    user.phone_verified = False
    db.session.commit()
    return jsonify({"message": "Phone number linked", "user": serialize_user(user, viewer_id=user.id)}), 200

@users_bp.route('/api/user/contact-avatar/<int:viewer_id>', methods=['POST'])
def set_contact_specific_avatar(viewer_id):
    """Set the current user's DP that only viewer_id will receive."""
    owner_id = get_current_user_id()
    if not owner_id:
        return jsonify({"error": "Unauthorized"}), 401
    if viewer_id == owner_id or not has_contact(owner_id, viewer_id):
        return jsonify({"error": "Choose one of your contacts"}), 403
    file = request.files.get('avatar')
    if not file or not file.filename:
        return jsonify({"error": "No avatar selected"}), 400
    filename = secure_filename(file.filename)
    extension = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    if extension not in ALLOWED_AVATAR_EXTENSIONS:
        return jsonify({"error": "Please upload a JPG, PNG, GIF, or WebP image"}), 400
    try:
        url = upload_to_cloudinary(file, folder='chietchat/contact-avatars', resource_type='image')
    except MediaStorageUnavailable as exc:
        return jsonify({"error": str(exc), "code": "MEDIA_STORAGE_UNAVAILABLE"}), 503
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Upload failed: {str(exc)}"}), 500
    override = ProfileAudienceAvatar.query.filter_by(owner_id=owner_id, viewer_id=viewer_id).first()
    deletion_task = queue_media_deletion(override.avatar_url, 'image') if override else None
    if override:
        override.avatar_url = url
        override.updated_at = utc_now()
    else:
        db.session.add(ProfileAudienceAvatar(owner_id=owner_id, viewer_id=viewer_id, avatar_url=url))
    db.session.commit()
    if deletion_task:
        process_media_deletion_task(deletion_task.id)
    socketio.emit('audience_avatar_updated', {
        "ownerId": owner_id,
        "avatar": url
    }, room=f"user_{viewer_id}")
    return jsonify({"avatar": url, "viewerId": viewer_id})

@users_bp.route('/api/user/contact-avatar/<int:viewer_id>', methods=['DELETE'])
def delete_contact_specific_avatar(viewer_id):
    owner_id = get_current_user_id()
    if not owner_id:
        return jsonify({"error": "Unauthorized"}), 401
    override = ProfileAudienceAvatar.query.filter_by(owner_id=owner_id, viewer_id=viewer_id).first()
    deletion_task = queue_media_deletion(override.avatar_url, 'image') if override else None
    if override:
        db.session.delete(override)
    db.session.commit()
    if deletion_task:
        process_media_deletion_task(deletion_task.id)
    owner = db.session.get(User, owner_id)
    fallback = serialize_user(owner, viewer_id=viewer_id)['avatar'] if owner else None
    socketio.emit('audience_avatar_updated', {
        "ownerId": owner_id,
        "avatar": fallback
    }, room=f"user_{viewer_id}")
    return jsonify({"ok": True, "avatar": fallback})

@users_bp.route('/api/users', methods=['GET'])
def get_users():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    contact_ids = get_contact_user_ids(user_id)
    if not contact_ids:
        return jsonify([])
    users = User.query.filter(User.id.in_(contact_ids)).all()
    return jsonify([serialize_user(u) for u in users])

@users_bp.route('/api/user/search', methods=['POST'])
def search_user():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    data = get_json_data()
    query = str(data.get('query') or data.get('phone') or '').strip()
    if not query:
        return jsonify({"error": "Enter a phone number or @userid"}), 400

    # Accept 10 digit phone numbers, optionally prefixed with India's country
    # code, as well as @handles/platform IDs and numeric account IDs.
    digits = normalize_phone(query)
    phone_digits = digits[2:] if len(digits) == 12 and digits.startswith('91') else digits
    user = None
    if len(phone_digits) == 10:
        user = User.query.filter_by(phone=phone_digits).first()

    if not user:
        handle = query.lstrip('@').strip().lower()
        user = User.query.filter(
            db.func.lower(User.platform_id) == handle
        ).first()

    if not user and query.isdigit():
        user = db.session.get(User, int(query))

    if user:
        if user.id == user_id:
            return jsonify({"error": "You cannot start a chat with yourself"}), 400
        added = add_contact(user_id, user.id)
        payload = serialize_user(user)
        payload["isContact"] = True
        payload["contactAdded"] = added
        return jsonify(payload)
    return jsonify({"error": "User not found"}), 200


@users_bp.route('/api/user/check-platform-id/<string:handle>', methods=['GET'])
def check_platform_id(handle):
    """Check if a @handle is available (real-time, no auth needed for UX)."""
    import re
    handle = handle.lstrip('@').strip().lower()
    if not re.match(r'^[a-z0-9_]{3,30}$', handle):
        return jsonify({"available": False, "error": "Handle must be 3-30 characters: letters, numbers, underscores only"})
    existing = User.query.filter(
        db.func.lower(User.platform_id) == handle
    ).first()
    return jsonify({"available": existing is None, "handle": handle})


def ensure_college_lobby_and_welcome(user):
    """Ensure user is placed into their college lobby, universal freshers lounge,
    and receives a direct welcome introduction so home screen is never empty."""
    try:
        college_clean = (user.college or '').strip()
        location_clean = (user.location or '').strip()

        # 1. Primary Campus / College Lobby
        if college_clean:
            lobby_name = f"{college_clean} Campus Lobby"
            lobby_desc = f"Official discussion lobby for {college_clean} students on Ducor. Connect, share notes, and hang out!"
        elif location_clean:
            lobby_name = f"{location_clean} Student Hub"
            lobby_desc = f"Open discussion lobby for students in {location_clean}."
        else:
            lobby_name = "Freshers & Campus Lounge 2026"
            lobby_desc = "Open community lounge for all freshers and students on Ducor."

        lobby = Chat.query.filter_by(name=lobby_name, is_group=True).first()
        if not lobby:
            lobby = Chat(
                is_group=True,
                is_public=True,
                name=lobby_name,
                description=lobby_desc,
                avatar=f"https://api.dicebear.com/7.x/identicon/svg?seed={lobby_name.replace(' ', '_')}"
            )
            db.session.add(lobby)
            db.session.flush()

        if not ChatParticipant.query.filter_by(chat_id=lobby.id, user_id=user.id).first():
            db.session.add(ChatParticipant(chat_id=lobby.id, user_id=user.id))
            intro_msg = Message(
                chat_id=lobby.id,
                sender_id=user.id,
                content=f"👋 Hello everyone! I just joined from {college_clean or location_clean or 'campus'}. Glad to connect with all of you!"
            )
            db.session.add(intro_msg)

        # 2. Universal Freshers Lounge (for broad connection)
        global_lounge_name = "Freshers & Campus Lounge 2026"
        if lobby_name != global_lounge_name:
            global_lounge = Chat.query.filter_by(name=global_lounge_name, is_group=True).first()
            if not global_lounge:
                global_lounge = Chat(
                    is_group=True,
                    is_public=True,
                    name=global_lounge_name,
                    description="Open student lounge connecting freshers across all colleges and cities!",
                    avatar="https://api.dicebear.com/7.x/identicon/svg?seed=Freshers_Campus_Lounge"
                )
                db.session.add(global_lounge)
                db.session.flush()
            if not ChatParticipant.query.filter_by(chat_id=global_lounge.id, user_id=user.id).first():
                db.session.add(ChatParticipant(chat_id=global_lounge.id, user_id=user.id))

        # 3. Direct Welcome Message from System Guide Bot
        bot = User.query.filter(User.username.in_(['Ducor Campus Guide', 'CHEETCHAT Campus Guide'])).first()
        if bot and bot.username != 'Ducor Campus Guide':
            bot.username = 'Ducor Campus Guide'
            bot.bio = 'Official Ducor Campus Guide & Welcome Assistant'
        if not bot:
            bot = User(
                username='Ducor Campus Guide',
                email='guide@cheetchat.app',
                phone='0000000000',
                platform_id='cheetchat_guide',
                is_verified=True,
                avatar='https://api.dicebear.com/7.x/bottts/svg?seed=cheetchat_guide',
                bio='Official Ducor Campus Guide & Welcome Assistant'
            )
            db.session.add(bot)
            db.session.flush()

        add_contact(user.id, bot.id)
        add_contact(bot.id, user.id)

        bot_chat = find_direct_chat(user.id, bot.id)
        if not bot_chat:
            bot_chat = Chat(is_group=False)
            db.session.add(bot_chat)
            db.session.flush()
            db.session.add(ChatParticipant(chat_id=bot_chat.id, user_id=user.id))
            db.session.add(ChatParticipant(chat_id=bot_chat.id, user_id=bot.id))

        # Check existing college peers
        peer_query = User.query.filter(User.id != user.id, User.id != bot.id)
        if college_clean:
            peer_query = peer_query.filter(db.func.lower(User.college) == college_clean.lower())
        elif location_clean:
            peer_query = peer_query.filter(db.func.lower(User.location) == location_clean.lower())
        peers = peer_query.limit(3).all()

        peer_handles = [f"@{p.platform_id or p.username}" for p in peers if p.platform_id or p.username]
        peer_hint = f"\n\n🏫 Aapke college se yeh log bhi hain: {', '.join(peer_handles)} — inhe Hi bolein!" if peer_handles else ""

        invite_code = user.referral_code or ensure_referral_code(user)
        welcome_text = (
            f"👋 Namaste {user.username}! Ducor Campus Network par aapka swagat hai.\n\n"
            f"✅ Humne aapko '{lobby_name}' me jod diya hai taaki aap turant classmates aur batchmates se baatein shuru kar sakein.{peer_hint}\n\n"
            f"🎁 15 Days Free Premium Reward: Doston ko WhatsApp aur Telegram se Ducor par bulayein (Invite Code: `{invite_code}`).\n\n"
            f"💻 Apna group banayein aur coding problems solve karein!\n"
            f"✨ Aria aur Arjun AI se baat karein aur instant help paayein!"
        )

        existing_welcome = Message.query.filter_by(chat_id=bot_chat.id, sender_id=bot.id).first()
        if not existing_welcome:
            welcome_msg = Message(chat_id=bot_chat.id, sender_id=bot.id, content=welcome_text)
            db.session.add(welcome_msg)

        db.session.commit()
    except Exception as e:
        db.session.rollback()
        print(f"Lobby and welcome error: {e}")


@users_bp.route('/api/user/setup-profile', methods=['POST'])
def setup_profile():
    """First-time profile setup: platform_id (handle), avatar, bio, website."""
    import re
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"error": "User not found"}), 404

    # Handle multipart or JSON
    platform_id = (request.form.get('platformId') or '').strip().lstrip('@').lower()
    bio = (request.form.get('bio') or '').strip()
    website_url = (request.form.get('websiteUrl') or '').strip()
    display_name = (request.form.get('username') or '').strip()

    # Validate handle only if provided (it's auto-generated during registration)
    if platform_id:
        if not re.match(r'^[a-z0-9_]{3,30}$', platform_id):
            return jsonify({"error": "Handle must be 3-30 chars: letters, numbers, underscores only"}), 400
        # Uniqueness check (exclude current user)
        existing = User.query.filter(
            db.func.lower(User.platform_id) == platform_id,
            User.id != user_id
        ).first()
        if existing:
            return jsonify({"error": "This handle is already taken. Try another one."}), 409
        user.platform_id = platform_id

    # Optional avatar upload
    deletion_task = None
    if 'avatar' in request.files:
        file = request.files['avatar']
        if file and file.filename:
            filename = file.filename
            extension = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
            if extension not in ALLOWED_AVATAR_EXTENSIONS:
                return jsonify({"error": "Please upload a JPG, PNG, GIF, or WebP image"}), 400
            try:
                url = upload_to_cloudinary(file, folder='chietchat/avatars', resource_type='image')
                deletion_task = queue_media_deletion(user.avatar, 'image')
                user.avatar = url
            except MediaStorageUnavailable as e:
                return jsonify({"error": str(e), "code": "MEDIA_STORAGE_UNAVAILABLE"}), 503
            except ValueError as e:
                return jsonify({"error": str(e)}), 400
            except Exception as e:
                return jsonify({"error": f"Avatar upload failed: {str(e)}"}), 500

    if display_name:
        user.username = display_name
    if 'bio' in request.form:
        user.bio = bio
        if bio:
            from datetime import timedelta
            user.bio_expires_at = utc_now() + timedelta(hours=24)
        else:
            user.bio_expires_at = None

    college = (request.form.get('college') or (request.json.get('college') if request.is_json else None) or '').strip()
    location = (request.form.get('location') or (request.json.get('location') if request.is_json else None) or '').strip()

    if college:
        user.college = college[:150]
    if location:
        user.location = location[:150]

    user.website_url = website_url or user.website_url
    user.profile_setup_done = True
    db.session.commit()
    if deletion_task:
        process_media_deletion_task(deletion_task.id)

    # Automatically add to college campus lobby, universal freshers lounge and send welcome intro
    ensure_college_lobby_and_welcome(user)

    payload = serialize_user(user)
    emit_to_user_chat_contacts(user_id, 'user_profile_updated', {"user": payload})
    return jsonify({"user": payload, "message": "Profile setup complete!"}), 200

@users_bp.route('/api/user/avatar', methods=['POST'])
def update_avatar():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    if 'avatar' not in request.files:
        return jsonify({"error": "No avatar selected"}), 400

    file = request.files['avatar']
    if file.filename == '':
        return jsonify({"error": "No avatar selected"}), 400

    filename = secure_filename(file.filename)
    extension = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    if extension not in {'jpg', 'jpeg', 'png', 'gif', 'webp'}:
        return jsonify({"error": "Please upload an image file"}), 400

    try:
        blocked, adult_score = reject_adult_content(file, 'image')
        if blocked:
            return jsonify({"error": "Adult profile photos are not allowed", "adultScore": adult_score}), 422
        url = upload_to_cloudinary(file, folder='chietchat/avatars', resource_type='image')
    except ModerationUnavailable:
        return jsonify({"error": "Media safety check is temporarily unavailable"}), 503
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"Upload failed: {str(e)}"}), 500

    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"error": "User not found"}), 404

    deletion_task = queue_media_deletion(user.avatar, 'image')
    user.avatar = url
    db.session.commit()
    if deletion_task:
        process_media_deletion_task(deletion_task.id)

    payload = {"user": serialize_user(user)}
    emit_to_user_chat_contacts(user_id, 'user_profile_updated', payload)
    return jsonify(payload)

@users_bp.route('/api/user/cover', methods=['POST'])
def update_cover():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    file = request.files.get('cover')
    if not file or not file.filename:
        return jsonify({"error": "No cover photo selected"}), 400
    extension = secure_filename(file.filename).rsplit('.', 1)[-1].lower()
    if extension not in ALLOWED_AVATAR_EXTENSIONS:
        return jsonify({"error": "Please upload an image file"}), 400
    try:
        blocked, adult_score = reject_adult_content(file, 'image')
        if blocked:
            return jsonify({"error": "Adult cover photos are not allowed", "adultScore": adult_score}), 422
        url = upload_to_cloudinary(file, folder='chietchat/covers', resource_type='image')
    except ModerationUnavailable:
        return jsonify({"error": "Media safety check is temporarily unavailable"}), 503
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    user = db.session.get(User, user_id)
    deletion_task = queue_media_deletion(user.cover_url, 'image')
    user.cover_url = url
    db.session.commit()
    if deletion_task:
        process_media_deletion_task(deletion_task.id)
    payload = serialize_user(user, viewer_id=user_id)
    return jsonify({"user": payload}), 200

@users_bp.route('/api/user/avatar', methods=['DELETE'])
def delete_avatar():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"error": "User not found"}), 404
    deletion_task = queue_media_deletion(user.avatar, 'image')
    user.avatar = None
    db.session.commit()
    if deletion_task:
        process_media_deletion_task(deletion_task.id)
    payload = {"user": serialize_user(user)}
    emit_to_user_chat_contacts(user_id, 'user_profile_updated', payload)
    return jsonify(payload)

@users_bp.route('/api/users/<int:req_user_id>/key', methods=['GET'])
def get_user_public_key(req_user_id):
    current_user_id = get_current_user_id()
    if not current_user_id:
        return jsonify({"error": "Unauthorized"}), 401
    if req_user_id != current_user_id and not has_contact(current_user_id, req_user_id):
        return jsonify({"error": "Forbidden"}), 403
    user = db.session.get(User, req_user_id)
    if user:
        return jsonify({"publicKey": user.public_key})
    return jsonify({"error": "User not found"}), 404

@users_bp.route('/api/user/key', methods=['POST'])
def update_public_key():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    data = get_json_data()
    public_key = data.get('publicKey')
    if not public_key:
        return jsonify({"error": "Public key is required"}), 400

    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"error": "User not found"}), 404

    replacing_existing_key = bool(user.public_key and user.public_key != public_key)
    recovery_backup = data.get('encryptedRecoveryKey')
    if replacing_existing_key:
        if data.get('resetExisting') is not True or not isinstance(recovery_backup, str) or not 50 <= len(recovery_backup) <= 20000:
            return jsonify({'error': 'A confirmed key reset with a recovery backup is required'}), 409
        user.encrypted_private_key = None
    if recovery_backup is not None:
        if not isinstance(recovery_backup, str) or not 50 <= len(recovery_backup) <= 20000:
            return jsonify({'error': 'Invalid encrypted recovery backup'}), 400
        user.encrypted_recovery_key = recovery_backup
    user.public_key = public_key
    db.session.commit()
    emit_to_user_chat_contacts(user_id, 'user_profile_updated', {
        'user': serialize_user(user, viewer_id=user_id)
    })
    return jsonify({"message": "Key updated"})

@users_bp.route('/api/user/block', methods=['POST'])
def block_user():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    data = get_json_data()
    blocked_id = data.get('userId')
    if not blocked_id:
        return jsonify({"error": "userId required"}), 400
    existing = Block.query.filter_by(blocker_id=user_id, blocked_id=blocked_id).first()
    if not existing:
        db.session.add(Block(blocker_id=user_id, blocked_id=blocked_id))
        db.session.commit()
    return jsonify({"ok": True})

@users_bp.route('/api/user/unblock', methods=['POST'])
def unblock_user():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    data = get_json_data()
    blocked_id = data.get('userId')
    Block.query.filter_by(blocker_id=user_id, blocked_id=blocked_id).delete()
    db.session.commit()
    return jsonify({"ok": True})

@users_bp.route('/api/user/blocked', methods=['GET'])
def get_blocked():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    blocked = Block.query.filter_by(blocker_id=user_id).all()
    return jsonify([b.blocked_id for b in blocked])

@users_bp.route('/api/user/blocked-details', methods=['GET'])
def get_blocked_details():
    """Returns blocked users with full user details for the activity screen."""
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    blocks = Block.query.filter_by(blocker_id=user_id).order_by(Block.created_at.desc()).all()
    result = []
    for b in blocks:
        blocked_user = db.session.get(User, b.blocked_id)
        if blocked_user:
            result.append({
                "id": b.id,
                "user": serialize_user(blocked_user),
                "blockedAt": iso_utc(b.created_at)
            })
    return jsonify(result)

@users_bp.route('/api/user/activity', methods=['GET'])
def get_user_activity():
    """Instagram-style activity: liked reels, liked posts, reel comments, post comments."""
    from models import ReelLike, Reel, ReelComment, SocialPostLike, SocialPost, SocialPostComment
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    # Liked Reels
    reel_likes = ReelLike.query.filter_by(user_id=user_id).order_by(ReelLike.created_at.desc()).limit(50).all()
    liked_reels = []
    for rl in reel_likes:
        reel = db.session.get(Reel, rl.reel_id)
        if reel:
            liked_reels.append({
                "id": rl.id,
                "reelId": reel.id,
                "videoUrl": reel.video_url,
                "caption": reel.caption or "",
                "user": serialize_user(reel.user),
                "likedAt": iso_utc(rl.created_at)
            })

    # Liked Posts
    post_likes = SocialPostLike.query.filter_by(user_id=user_id).order_by(SocialPostLike.created_at.desc()).limit(50).all()
    liked_posts = []
    for pl in post_likes:
        post = db.session.get(SocialPost, pl.post_id)
        if post:
            liked_posts.append({
                "id": pl.id,
                "postId": post.id,
                "caption": post.caption or "",
                "mediaUrl": post.media_url,
                "mediaType": post.media_type,
                "user": serialize_user(post.user),
                "likedAt": iso_utc(pl.created_at)
            })

    # Reel Comments
    reel_comments = ReelComment.query.filter_by(user_id=user_id).order_by(ReelComment.created_at.desc()).limit(50).all()
    my_reel_comments = []
    for rc in reel_comments:
        reel = db.session.get(Reel, rc.reel_id)
        if reel:
            my_reel_comments.append({
                "id": rc.id,
                "reelId": reel.id,
                "content": rc.content,
                "videoUrl": reel.video_url,
                "reelCaption": reel.caption or "",
                "reelUser": serialize_user(reel.user),
                "commentedAt": iso_utc(rc.created_at)
            })

    # Post Comments
    post_comments = SocialPostComment.query.filter_by(user_id=user_id).order_by(SocialPostComment.created_at.desc()).limit(50).all()
    my_post_comments = []
    for pc in post_comments:
        post = db.session.get(SocialPost, pc.post_id)
        if post:
            my_post_comments.append({
                "id": pc.id,
                "postId": post.id,
                "content": pc.content,
                "postCaption": post.caption or "",
                "mediaUrl": post.media_url,
                "postUser": serialize_user(post.user),
                "commentedAt": iso_utc(pc.created_at)
            })

    return jsonify({
        "likedReels": liked_reels,
        "likedPosts": liked_posts,
        "reelComments": my_reel_comments,
        "postComments": my_post_comments
    })

@users_bp.route('/api/users/profile', methods=['POST'])
def update_profile():
    import re
    user_id = get_current_user_id()
    if not user_id: return jsonify({"error": "Unauthorized"}), 401
    data = request.json
    user = db.session.get(User, user_id)
    if data.get('username'):
        user.username = data['username'].strip()
    if 'bio' in data:
        bio_val = data['bio'].strip() if data['bio'] else ""
        user.bio = bio_val
        if bio_val:
            from datetime import timedelta
            user.bio_expires_at = utc_now() + timedelta(hours=24)
        else:
            user.bio_expires_at = None
    user.website_url = data.get('websiteUrl', user.website_url)
    # Update platform handle if provided
    new_platform_id = str(data.get('platformId') or '').strip().lstrip('@').lower()
    if new_platform_id and new_platform_id != (user.platform_id or ''):
        if not re.match(r'^[a-z0-9_]{3,30}$', new_platform_id):
            return jsonify({"error": "Handle must be 3-30 chars: letters, numbers, underscores only"}), 400
        existing = User.query.filter(
            db.func.lower(User.platform_id) == new_platform_id,
            User.id != user_id
        ).first()
        if existing:
            return jsonify({"error": "This handle is already taken"}), 409
        user.platform_id = new_platform_id
    # Gender update
    if 'gender' in data and data['gender'] in ('male', 'female', ''):
        user.gender = data['gender'] or None
    if 'college' in data:
        user.college = str(data.get('college') or '').strip()[:150] or None
    if 'location' in data:
        user.location = str(data.get('location') or '').strip()[:150] or None
    if 'birthDate' in data:
        from datetime import date
        raw_birth_date = str(data.get('birthDate') or '').strip()
        if not raw_birth_date:
            user.birth_date = None
        else:
            try:
                parsed_birth_date = date.fromisoformat(raw_birth_date)
            except ValueError:
                return jsonify({"error": "Enter a valid birth date"}), 400
            today = date.today()
            if parsed_birth_date > today or parsed_birth_date.year < today.year - 120:
                return jsonify({"error": "Enter a valid birth date"}), 400
            user.birth_date = parsed_birth_date
    db.session.commit()
    payload = serialize_user(user)
    emit_to_user_chat_contacts(user_id, 'user_profile_updated', {"user": payload})
    return jsonify(payload)


@users_bp.route('/api/contacts/birthdays', methods=['GET'])
def contact_birthdays():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    from datetime import date
    today = date.today()
    contacts = User.query.filter(User.id.in_(get_contact_user_ids(user_id)), User.birth_date.isnot(None)).all()
    result = []
    for contact in contacts:
        is_today = contact.birth_date.month == today.month and contact.birth_date.day == today.day
        if is_today:
            result.append({
                "id": f"birthday-{contact.id}-{today.year}", "type": "birthday_reminder",
                "content": "has a birthday today 🎂", "targetId": contact.id,
                "isRead": False, "createdAt": today.isoformat() + "T00:00:00Z",
                "sender": serialize_user(contact, viewer_id=user_id), "postPreview": None,
            })
    return jsonify(result)


@users_bp.route('/api/users/<int:contact_id>/birthday-wish', methods=['POST'])
def send_birthday_wish(contact_id):
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    if contact_id not in get_contact_user_ids(user_id):
        return jsonify({"error": "Birthday wishes can only be sent to contacts"}), 403
    from datetime import date
    contact = db.session.get(User, contact_id)
    today = date.today()
    if not contact or not contact.birth_date or (contact.birth_date.month, contact.birth_date.day) != (today.month, today.day):
        return jsonify({"error": "This contact does not have a birthday today"}), 400
    existing = Notification.query.filter_by(
        recipient_id=contact_id, sender_id=user_id, type='birthday_wish', target_id=today.year
    ).first()
    if existing:
        return jsonify({"message": "Birthday wish already sent", "sent": True})
    db.session.add(Notification(
        recipient_id=contact_id, sender_id=user_id, type='birthday_wish',
        content='wished you a Happy Birthday! 🎉🎂', target_id=today.year,
    ))
    db.session.commit()
    return jsonify({"message": "Birthday wish sent!", "sent": True}), 201


@users_bp.route('/api/users/<int:followed_id>/follow', methods=['POST'])
def toggle_follow(followed_id):
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    
    if user_id == followed_id:
        return jsonify({"error": "Cannot follow yourself"}), 400
    
    target = db.session.get(User, followed_id)
    if not target:
        return jsonify({"error": "User not found"}), 404
    existing = Follow.query.filter_by(follower_id=user_id, followed_id=followed_id).first()
    if existing:
        db.session.delete(existing)
        db.session.commit()
        return jsonify({"isFollowing": False})

    pending = ProfileFollowRequest.query.filter_by(requester_id=user_id, profile_owner_id=followed_id).first()
    if pending:
        db.session.delete(pending)
        db.session.commit()
        return jsonify({"isFollowing": False, "followRequested": False})

    if target.is_profile_private:
        db.session.add(ProfileFollowRequest(requester_id=user_id, profile_owner_id=followed_id))
        db.session.commit()
        create_notification(recipient_id=followed_id, sender_id=user_id, n_type='follow_request', content="requested to follow you", target_id=user_id)
        return jsonify({"isFollowing": False, "followRequested": True})
    
    db.session.add(Follow(follower_id=user_id, followed_id=followed_id))
    db.session.commit()
    
    create_notification(
        recipient_id=followed_id,
        sender_id=user_id,
        n_type='follow',
        content="started following you",
        target_id=user_id
    )
    
    return jsonify({"isFollowing": True})


@users_bp.route('/api/user/follow-requests', methods=['GET'])
def get_profile_follow_requests():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    requests = ProfileFollowRequest.query.filter_by(profile_owner_id=user_id).order_by(ProfileFollowRequest.created_at.desc()).limit(100).all()
    return jsonify([{
        "id": item.id,
        "createdAt": item.created_at.isoformat() if item.created_at else None,
        "user": serialize_user(item.requester, viewer_id=user_id),
    } for item in requests])


@users_bp.route('/api/user/follow-requests/<int:request_id>', methods=['POST'])
def review_profile_follow_request(request_id):
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    follow_request = db.session.get(ProfileFollowRequest, request_id)
    if not follow_request or follow_request.profile_owner_id != user_id:
        return jsonify({"error": "Request not found"}), 404
    action = str((request.get_json(silent=True) or {}).get('action') or '').lower()
    if action not in {'approve', 'reject'}:
        return jsonify({"error": "Choose approve or reject"}), 400
    if action == 'approve' and not Follow.query.filter_by(follower_id=follow_request.requester_id, followed_id=user_id).first():
        db.session.add(Follow(follower_id=follow_request.requester_id, followed_id=user_id))
    db.session.delete(follow_request)
    db.session.commit()
    return jsonify({"status": action})


@users_bp.route('/api/users/suggestions', methods=['GET'])
def suggested_users():
    """Suggest real accounts prioritizing matching college/university and location."""
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    viewer = db.session.get(User, user_id)
    limit = min(max(request.args.get('limit', 8, type=int), 1), 30)
    filter_type = request.args.get('filter', 'all').lower()  # 'all', 'college', 'location'

    followed_ids = [row.followed_id for row in Follow.query.filter_by(follower_id=user_id).all()]
    excluded_ids = followed_ids + [user_id]

    viewer_college = (viewer.college or '').strip().lower() if viewer else ''
    viewer_location = (viewer.location or '').strip().lower() if viewer else ''

    scored_accounts = []
    seen_ids = set(excluded_ids)

    # 1. College matches (highest priority)
    if viewer_college and filter_type in ('all', 'college'):
        college_users = (
            User.query
            .filter(
                ~User.id.in_(list(seen_ids)),
                db.func.lower(User.college).like(f"%{viewer_college}%")
            )
            .order_by(User.created_at.desc())
            .limit(limit)
            .all()
        )
        for u in college_users:
            scored_accounts.append((u, "college"))
            seen_ids.add(u.id)

    # 2. Location matches (next priority)
    if viewer_location and len(scored_accounts) < limit and filter_type in ('all', 'location'):
        loc_users = (
            User.query
            .filter(
                ~User.id.in_(list(seen_ids)),
                db.func.lower(User.location).like(f"%{viewer_location}%")
            )
            .order_by(User.created_at.desc())
            .limit(limit - len(scored_accounts))
            .all()
        )
        for u in loc_users:
            scored_accounts.append((u, "location"))
            seen_ids.add(u.id)

    # 3. General recent / active users to fill remaining slots (if filter is 'all')
    if len(scored_accounts) < limit and filter_type == 'all':
        remaining = (
            User.query
            .filter(~User.id.in_(list(seen_ids)))
            .order_by(User.created_at.desc(), User.id.desc())
            .limit(limit - len(scored_accounts))
            .all()
        )
        for u in remaining:
            scored_accounts.append((u, "general"))
            seen_ids.add(u.id)

    payload = []
    for account, reason_type in scored_accounts:
        item = serialize_user(account, viewer_id=user_id)
        item["isFollowing"] = False
        item["isContact"] = has_contact(user_id, account.id)
        existing_chat = find_direct_chat(user_id, account.id)
        item["hasChat"] = bool(existing_chat)
        item["chatId"] = existing_chat.id if existing_chat else None
        item["followersCount"] = Follow.query.filter_by(followed_id=account.id).count()

        same_college = bool(viewer_college and account.college and viewer_college in (account.college or '').lower())
        same_loc = bool(viewer_location and account.location and viewer_location in (account.location or '').lower())
        item["sameCollege"] = same_college
        item["sameLocation"] = same_loc

        if same_college:
            item["suggestionReason"] = f"🏫 Same College: {account.college}"
        elif same_loc:
            item["suggestionReason"] = f"📍 In your city: {account.location}"
        elif account.college:
            item["suggestionReason"] = f"🎓 {account.college}"
        elif account.location:
            item["suggestionReason"] = f"📍 {account.location}"
        elif item["followersCount"] >= 3:
            item["suggestionReason"] = "Popular on Ducor"
        else:
            item["suggestionReason"] = "New on Ducor"

        payload.append(item)

    return jsonify(payload)


@users_bp.route('/api/users/<int:target_id>/connect', methods=['POST'])
def connect_user(target_id):
    """Send a connection request / add contact and open/create direct chat."""
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401

    if user_id == target_id:
        return jsonify({"error": "Cannot connect with yourself"}), 400

    target = db.session.get(User, target_id)
    if not target:
        return jsonify({"error": "User not found"}), 404

    viewer = db.session.get(User, user_id)

    # Establish mutual contact
    add_contact(user_id, target_id)
    add_contact(target_id, user_id)

    # Ensure a direct chat exists so they can talk immediately
    direct_chat = find_direct_chat(user_id, target_id)
    if not direct_chat:
        direct_chat = Chat(is_group=False)
        db.session.add(direct_chat)
        db.session.flush()
        db.session.add(ChatParticipant(chat_id=direct_chat.id, user_id=user_id))
        db.session.add(ChatParticipant(chat_id=direct_chat.id, user_id=target_id))
        db.session.commit()

    # Create notification with campus context
    campus_context = ""
    if viewer and viewer.college and target.college and viewer.college.lower() == target.college.lower():
        campus_context = f" from your college ({viewer.college})"
    elif viewer and viewer.college:
        campus_context = f" from {viewer.college}"
    elif viewer and viewer.location:
        campus_context = f" from {viewer.location}"

    create_notification(
        recipient_id=target_id,
        sender_id=user_id,
        n_type='connect_request',
        content=f"sent you a connection request and started a chat{campus_context}",
        target_id=user_id
    )

    return jsonify({
        "ok": True,
        "connected": True,
        "chatId": direct_chat.id,
        "message": f"Connected with {target.username}!"
    }), 200

@users_bp.route('/api/user/privacy', methods=['PUT'])
def update_privacy_settings():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"error": "User not found"}), 404
        
    data = request.get_json(silent=True) or {}
    
    if 'hideLastSeen' in data:
        user.hide_last_seen = bool(data.get('hideLastSeen'))
    if 'lastSeenExceptions' in data:
        user.last_seen_exceptions = str(data.get('lastSeenExceptions') or '')[:1000]
    if 'hideOnlineStatus' in data:
        user.hide_online_status = bool(data.get('hideOnlineStatus'))
    if 'readReceipts' in data:
        user.read_receipts = bool(data.get('readReceipts'))
    if 'profilePhotoPrivacy' in data:
        val = data.get('profilePhotoPrivacy')
        if val in ['everyone', 'contacts', 'contacts_except', 'only', 'nobody']:
            user.profile_photo_privacy = val
    if 'profilePhotoExceptions' in data:
        user.profile_photo_exceptions = str(data.get('profilePhotoExceptions') or '')[:1000]
    if 'storyPrivacy' in data:
        val = data.get('storyPrivacy')
        if val in ['contacts', 'contacts_except', 'only', 'nobody']:
            user.story_privacy = val
    if 'storyPrivacyExceptions' in data:
        user.story_privacy_exceptions = str(data.get('storyPrivacyExceptions') or '')[:1000]
    if 'phoneNumberPrivacy' in data:
        val = data.get('phoneNumberPrivacy')
        if val in ['everyone', 'contacts', 'nobody']:
            user.phone_number_privacy = val
    if 'isProfilePrivate' in data:
        user.is_profile_private = bool(data.get('isProfilePrivate'))

    db.session.commit()
    
    payload = serialize_user(user, viewer_id=user.id)
    emit_to_user_chat_contacts(user_id, 'user_profile_updated', {"user": payload})
    return jsonify(payload)


@users_bp.route('/api/user/preferences', methods=['PUT'])
def update_ui_preferences():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    user = db.session.get(User, user_id)
    data = request.get_json(silent=True) or {}
    allowed = {
        'theme', 'wallpaper', 'fontSize', 'customFont', 'bubbleColor',
        'animatedTheme', 'snapModeDefault', 'messageSounds', 'desktopAlerts',
        'callSounds', 'mediaAutoDownload', 'dataSaver', 'hdMedia',
        'screenshotAlerts', 'spamDetection', 'incognitoKeyboard',
        'reelsDefaultFeed', 'reelsAutoplay', 'reelsMuted', 'reelsDataSaver',
        'reelsInterests',
        'customBellMessage',
        'socialDefaultFeed', 'socialAutoplayVideos', 'socialMutedVideos',
        'socialMonetizePosts',
    }
    try:
        current = json.loads(user.ui_preferences or '{}')
    except (TypeError, ValueError):
        current = {}
    for key, value in data.items():
        if key in allowed and isinstance(value, (str, bool, int, float)):
            current[key] = value if not isinstance(value, str) else value[:120]
    user.ui_preferences = json.dumps(current)
    db.session.commit()
    return jsonify({"uiPreferences": current})


@users_bp.route('/api/premium/referral', methods=['GET'])
def premium_referral_status():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    user = db.session.get(User, user_id)
    payload = premium_referral_payload(user)
    db.session.commit()
    return jsonify(payload)


@users_bp.route('/api/premium/referral/apply', methods=['POST'])
def apply_premium_referral():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
    user = db.session.get(User, user_id)
    if user.referred_by_id:
        return jsonify({"error": "A referral coupon is already linked to this account"}), 409
    from datetime import timedelta
    if user.created_at and user.created_at < utc_now() - timedelta(days=7):
        return jsonify({"error": "Referral coupons can only be applied during the first 7 days"}), 403
    code = str(get_json_data().get('code') or '').strip().upper()
    referrer = User.query.filter(db.func.upper(User.referral_code) == code).first() if code else None
    if not referrer:
        return jsonify({"error": "Referral coupon is invalid"}), 404
    if referrer.id == user.id:
        return jsonify({"error": "You cannot use your own coupon"}), 400
    user.referred_by_id = referrer.id
    verified_count = User.query.filter_by(referred_by_id=referrer.id, email_verified=True).count()
    if verified_count >= 7:
        referrer.is_premium = True
        referrer.is_verified = True
        referrer.premium_unlocked_at = referrer.premium_unlocked_at or utc_now()
    db.session.commit()
    return jsonify({"message": "Referral coupon applied", "referrer": serialize_user(referrer, viewer_id=user_id)}), 200

@users_bp.route('/api/user/report', methods=['POST'])
def report_user():
    user_id = get_current_user_id()
    if not user_id:
        return jsonify({"error": "Unauthorized"}), 401
        
    data = request.get_json(silent=True) or {}
    reported_id = data.get('userId')
    reason = str(data.get('reason') or '').strip()
    
    if not reported_id or not reason:
        return jsonify({"error": "User ID and reason are required"}), 400
        
    reported_user = db.session.get(User, reported_id)
    if not reported_user:
        return jsonify({"error": "User not found"}), 404
        
    from models import UserReport
    report = UserReport(reporter_id=user_id, reported_id=reported_id, reason=reason[:250])
    db.session.add(report)
    db.session.commit()
    
    return jsonify({"ok": True, "message": "User reported successfully"})
