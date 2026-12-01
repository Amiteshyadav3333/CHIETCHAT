from flask import request, current_app
from flask_socketio import emit, join_room, leave_room
from sqlalchemy.exc import IntegrityError
from models import db, User, Chat, ChatParticipant, Message, CallRecord
import json
from utils import (
    decode_socket_user_id, utc_now, iso_utc, get_socket_user_id,
    user_can_access_chat, is_user_online, emit_to_user_chat_contacts,
    get_chat_participant_ids, is_blocked, has_contact, send_push_notification, claim_upload_asset
)
from extensions import socket_users, user_connection_counts, socket_presence_lock
from scheduled_messages import valid_encrypted_envelope
import datetime
import uuid
import time
import threading
from collections import defaultdict, deque
from features.calls import CallInviteRegistry
from features.location import register_location_socket_handlers

MAX_DIRECT_SNAP_VIDEO_BYTES = 15 * 1024 ** 3
SNAP_ENCRYPTION_CHUNK_BYTES = 1024 ** 2

ALLOWED_MESSAGE_TYPES = {
    'text', 'image', 'video', 'video_note', 'audio', 'file', 'gif', 'sticker',
    'location', 'live_location', 'contact', 'poll', 'game', 'gift', 'birthday',
    'ride', 'payment', 'business_auto_reply',
    'drawing',
}
MIN_MESSAGE_TTL = 1
MAX_MESSAGE_TTL = 315360000
_call_signal_windows = defaultdict(deque)
_call_signal_windows_lock = threading.Lock()
_call_invites = CallInviteRegistry()
_game_presence = defaultdict(dict)
_game_presence_lock = threading.Lock()
_live_note_windows = defaultdict(deque)
_live_note_windows_lock = threading.Lock()
_bell_windows = defaultdict(deque)
_bell_windows_lock = threading.Lock()

def register_socket_events(socketio):
    register_location_socket_handlers(socketio)
    def has_call_access(user_id, chat_id):
        if user_can_access_chat(user_id, chat_id):
            return True
        return _call_invites.allows(chat_id, user_id)

    def game_room(chat_id, game_code):
        return f"game_{chat_id}_{game_code}"

    def emit_game_presence(room):
        with _game_presence_lock:
            users = list({entry['userId']: entry for entry in _game_presence.get(room, {}).values()}.values())
        socketio.emit('game_presence_update', {'room': room, 'players': users}, room=room)

    def leave_all_game_rooms(sid):
        affected = []
        with _game_presence_lock:
            for room, members in list(_game_presence.items()):
                if members.pop(sid, None):
                    affected.append(room)
                if not members:
                    _game_presence.pop(room, None)
        for room in affected:
            emit_game_presence(room)

    def allow_call_signal(user_id):
        redis_client = current_app.extensions.get('cheetchat_redis')
        if redis_client is not None:
            try:
                key = f'cheetchat:call-signal-rate:{user_id}'
                count = redis_client.eval(
                    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
                    1, key,
                )
                return count <= 600
            except Exception:
                current_app.logger.exception('Call signaling rate limiter unavailable')
                if current_app.config.get('IS_PRODUCTION'):
                    return False
        now = time.monotonic()
        with _call_signal_windows_lock:
            window = _call_signal_windows[user_id]
            while window and window[0] <= now - 60:
                window.popleft()
            if len(window) >= 600:
                return False
            window.append(now)
            return True

    def valid_session_description(data, field, expected_type):
        description = data.get(field) if isinstance(data, dict) else None
        return bool(
            isinstance(description, dict) and description.get('type') == expected_type and
            isinstance(description.get('sdp'), str) and 0 < len(description['sdp']) <= 100_000
        )

    def sanitized_candidate(data):
        candidate = data.get('candidate') if isinstance(data, dict) else None
        if not isinstance(candidate, dict):
            return None
        value = candidate.get('candidate')
        mid = candidate.get('sdpMid')
        line = candidate.get('sdpMLineIndex')
        if not isinstance(value, str) or len(value) > 4096:
            return None
        if mid is not None and (not isinstance(mid, str) or len(mid) > 256):
            return None
        if line is not None and (not isinstance(line, int) or isinstance(line, bool) or line < 0 or line > 100):
            return None
        return {'candidate': value, 'sdpMid': mid, 'sdpMLineIndex': line}

    def allow_message_send(user_id):
        redis_client = current_app.extensions.get('cheetchat_redis')
        if redis_client is not None:
            try:
                key = f'cheetchat:socket-message-rate:v2:{user_id}'
                count = redis_client.eval(
                    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
                    1, key,
                )
                return count <= 120
            except Exception:
                current_app.logger.exception('Socket message rate limiter unavailable')
                if current_app.config.get('IS_PRODUCTION'):
                    return False
        cutoff = utc_now() - datetime.timedelta(minutes=1)
        return Message.query.filter(
            Message.sender_id == user_id, Message.timestamp >= cutoff,
        ).count() < 120

    def allow_ephemeral_socket_event(user_id, chat_id, event_name, limit, window_seconds):
        redis_client = current_app.extensions.get('cheetchat_redis')
        if redis_client is not None:
            try:
                key = f'cheetchat:{event_name}:{user_id}:{chat_id}'
                count = redis_client.eval(
                    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
                    1, key, window_seconds,
                )
                return count <= limit
            except Exception:
                current_app.logger.exception('%s rate limiter unavailable', event_name)
                if current_app.config.get('IS_PRODUCTION'):
                    return False
        windows = _live_note_windows if event_name == 'live-note' else _bell_windows
        lock = _live_note_windows_lock if event_name == 'live-note' else _bell_windows_lock
        now = time.monotonic()
        with lock:
            attempts = windows[(user_id, chat_id)]
            while attempts and attempts[0] <= now - window_seconds:
                attempts.popleft()
            if len(attempts) >= limit:
                return False
            attempts.append(now)
        return True

    def authorized_call_target(data):
        """Allow signaling only between sockets inside the same authorized call."""
        if not isinstance(data, dict):
            return False
        user_id = get_socket_user_id()
        target_sid = str(data.get('to') or '')
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError):
            return False
        if not user_id or not target_sid or not has_call_access(user_id, chat_id):
            return False
        room = f"call_{chat_id}"
        members = socketio.server.manager.get_participants('/', room)
        member_sids = {item[0] if isinstance(item, tuple) else item for item in members}
        with socket_presence_lock:
            target_connected = socket_users.get(target_sid) is not None
        return (
            request.sid in member_sids and target_sid in member_sids and
            target_connected and allow_call_signal(user_id)
        )

    def acquire_call_ring_cooldown(user_id, chat_id):
        """Allow one call-start notification per user/chat every 30 seconds."""
        redis_client = current_app.extensions.get('cheetchat_redis')
        if redis_client is not None:
            try:
                return bool(redis_client.set(
                    f'cheetchat:call-ring:{user_id}:{chat_id}', '1', nx=True, ex=30
                ))
            except Exception:
                current_app.logger.exception('Call ring rate limiter unavailable')
                if current_app.config.get('IS_PRODUCTION'):
                    return False
        cutoff = utc_now() - datetime.timedelta(seconds=30)
        recent = CallRecord.query.filter(
            CallRecord.chat_id == chat_id,
            CallRecord.caller_id == user_id,
            CallRecord.started_at >= cutoff,
        ).first()
        return recent is None

    @socketio.on('connect')
    def on_connect(auth):
        user_id = decode_socket_user_id(auth, current_app.config['JWT_SECRET_KEY'])
        if not user_id:
            return False
        user_id = int(user_id)
        with socket_presence_lock:
            socket_users[request.sid] = user_id
            user_connection_counts[user_id] = user_connection_counts.get(user_id, 0) + 1

        user = db.session.get(User, user_id)
        if not user:
            with socket_presence_lock:
                socket_users.pop(request.sid, None)
                user_connection_counts[user_id] = max(user_connection_counts.get(user_id, 1) - 1, 0)
            return False
        user.last_seen = utc_now()
        db.session.commit()

        join_room(f"user_{user_id}")
            
        # Mark all pending messages as delivered
        chats = ChatParticipant.query.filter_by(user_id=user_id).all()
        has_updates = False
        for c in chats:
            undelivered = Message.query.filter(
                Message.chat_id == c.chat_id,
                Message.sender_id != user_id,
                Message.status == 'sent'
            ).all()
            for m in undelivered:
                m.status = 'delivered'
                m.delivered_at = utc_now()
                has_updates = True
                socketio.emit('message_status_update', {
                    "messageId": m.id,
                    "chatId": m.chat_id,
                    "status": 'delivered',
                    "deliveredAt": iso_utc(m.delivered_at)
                }, room=f"user_{m.sender_id}")
        if has_updates:
            db.session.commit()

        emit_to_user_chat_contacts(user_id, 'presence_update', {
            "userId": user_id,
            "isOnline": True,
            "lastSeen": iso_utc(user.last_seen)
        })

    @socketio.on('disconnect')
    def on_disconnect():
        with socket_presence_lock:
            user_id = socket_users.pop(request.sid, None)
        if not user_id:
            return

        leave_all_game_rooms(request.sid)

        with socket_presence_lock:
            user_connection_counts[user_id] = max(user_connection_counts.get(user_id, 1) - 1, 0)
            went_offline = user_connection_counts[user_id] == 0
            if went_offline:
                user_connection_counts.pop(user_id, None)
        if went_offline:
            user = db.session.get(User, user_id)
            if user:
                user.last_seen = utc_now()
                db.session.commit()
                emit_to_user_chat_contacts(user_id, 'presence_update', {
                    "userId": user_id,
                    "isOnline": False,
                    "lastSeen": iso_utc(user.last_seen)
                })

    @socketio.on('join_room')
    def on_join(data):
        user_id = get_socket_user_id()
        if not user_id:
            emit('room_error', {"error": "Unauthorized"})
            return

        room = str(data.get('room', ''))
        if room == 'global':
            join_room('global')
            return

        try:
            chat_id = int(room)
        except (TypeError, ValueError):
            emit('room_error', {"error": "Invalid room"})
            return

        if not user_can_access_chat(user_id, chat_id):
            emit('room_error', {"error": "Forbidden"})
            return

        join_room(room)

    @socketio.on('send_message')
    def on_message(data):
        socket_user_id = get_socket_user_id()
        if not socket_user_id:
            emit('message_error', {"error": "Unauthorized"})
            return {"ok": False, "error": "Unauthorized"}

        if not isinstance(data, dict):
            return {"ok": False, "error": "Invalid message data", "retryable": False}
        chat_id = data.get('chatId')
        content = data.get('content')
        kind = data.get('kind', 'text')

        if not chat_id or content is None:
            emit('message_error', {"error": "Invalid message data"})
            return {"ok": False, "error": "Invalid message data"}

        try:
            chat_id = int(chat_id)
        except (TypeError, ValueError):
            emit('message_error', {"error": "Invalid message data"})
            return {"ok": False, "error": "Invalid message data"}

        if not user_can_access_chat(socket_user_id, chat_id):
            emit('message_error', {"error": "Sender is not a chat participant"})
            return {"ok": False, "error": "Sender is not a chat participant"}

        chat = db.session.get(Chat, chat_id)
        if chat and chat.is_group and getattr(chat, 'is_chat_disabled', False):
            if chat.group_admin_id != socket_user_id:
                emit('message_error', {"error": "Only admins can send messages in this group"})
                return {"ok": False, "error": "Only admins can send messages in this group"}

        # Check for blocks in direct chats
        participants = ChatParticipant.query.filter_by(chat_id=chat_id).all()
        if len(participants) == 2:
            other_uid = next(p.user_id for p in participants if p.user_id != socket_user_id)
            if is_blocked(socket_user_id, other_uid):
                emit('message_error', {"error": "Message blocked"})
                return {"ok": False, "error": "Message blocked"}

        participant_ids = {str(participant.user_id) for participant in participants}
        if not valid_encrypted_envelope(content):
            return {"ok": False, "error": "A valid encrypted message envelope is required", "retryable": False}
        try:
            envelope_recipient_ids = set(json.loads(content)['recipients'])
        except (TypeError, ValueError, KeyError):
            return {"ok": False, "error": "Invalid encrypted message envelope", "retryable": False}
        if not participant_ids.issubset(envelope_recipient_ids):
            return {"ok": False, "error": "Encrypted envelope is missing a chat participant", "retryable": False}

        client_message_id = str(data.get('clientMessageId') or '').strip()[:100] or None
        if not client_message_id:
            return {"ok": False, "error": "clientMessageId is required", "retryable": False}
        asset_id = str(data.get('assetId') or '').strip() or None
        message_type = str(data.get('type') or 'text')
        if message_type not in ALLOWED_MESSAGE_TYPES:
            return {"ok": False, "error": "Unsupported message type", "retryable": False}
        direct_snap_video = data.get('directSnapVideo') is True
        if direct_snap_video and (
                message_type not in ('video', 'video_note') or not chat or not chat.snap_mode
                or chat.is_group or asset_id):
            return {"ok": False, "error": "Direct Snap video messages require an active one-to-one Snap session", "retryable": False}
        if chat and chat.is_group and chat.group_admin_id != socket_user_id:
            media_types = {'image', 'video', 'video_note', 'audio', 'file', 'gif', 'sticker', 'drawing'}
            if message_type in media_types and getattr(chat, 'members_can_send_media', True) is False:
                return {"ok": False, "error": "Only admins can send media in this group", "retryable": False}
            slow_seconds = int(getattr(chat, 'slow_mode_seconds', 0) or 0)
            if slow_seconds:
                last_sent = Message.query.filter_by(chat_id=chat_id, sender_id=socket_user_id).order_by(Message.timestamp.desc()).first()
                if last_sent and last_sent.timestamp:
                    elapsed = (utc_now() - last_sent.timestamp).total_seconds()
                    if elapsed < slow_seconds:
                        wait_for = max(1, int(slow_seconds - elapsed))
                        return {"ok": False, "error": f"Slow mode: wait {wait_for} seconds", "retryable": False}
        try:
            ttl = int(data.get('ttl') or 0)
        except (TypeError, ValueError):
            return {"ok": False, "error": "Invalid disappearing-message duration", "retryable": False}
        if ttl != 0 and not (MIN_MESSAGE_TTL <= ttl <= MAX_MESSAGE_TTL):
            return {"ok": False, "error": "Invalid disappearing-message duration", "retryable": False}
        snap_mode = bool(getattr(chat, 'snap_mode', False)) or data.get('snapMode') is True
        if snap_mode:
            ttl = 7 * 24 * 60 * 60
        allowed_asset_kinds = {
            'image': {'image'}, 'video': {'video'}, 'video_note': {'video'},
            'audio': {'audio'}, 'file': {'document'}, 'sticker': {'image'},
        }.get(message_type)
        if asset_id and not allowed_asset_kinds:
            return {"ok": False, "error": "Upload asset is not valid for this message type", "retryable": False}
        if client_message_id:
            existing = Message.query.filter_by(
                sender_id=socket_user_id, chat_id=chat_id, client_message_id=client_message_id
            ).first()
            if existing:
                if asset_id:
                    try:
                        claim_upload_asset(
                            asset_id, socket_user_id, 'message', existing.id, allowed_asset_kinds
                        )
                        db.session.commit()
                    except ValueError as error:
                        db.session.rollback()
                        return {"ok": False, "error": str(error), "retryable": False}
                return {"ok": True, "messageId": existing.id, "duplicate": True}

        if not allow_message_send(socket_user_id):
            return {"ok": False, "error": "Message rate limit exceeded", "retryable": True}

        reply_to_id = data.get('replyToId')
        if reply_to_id is not None:
            try:
                reply_to_id = int(reply_to_id)
            except (TypeError, ValueError):
                return {"ok": False, "error": "Invalid reply target", "retryable": False}
            reply_target = db.session.get(Message, reply_to_id)
            if not reply_target or reply_target.chat_id != chat_id:
                return {"ok": False, "error": "Invalid reply target", "retryable": False}

        new_msg = Message(
            chat_id=chat_id,
            sender_id=socket_user_id,
            client_message_id=client_message_id,
            content=content,
            type=message_type,
            ttl=ttl,
            snap_mode=snap_mode,
            snap_expires_at=None,
            reply_to_id=reply_to_id,
            # Reply preview plaintext must never bypass the encrypted envelope.
            reply_content=None,
            reply_sender_name=None,
        )
        db.session.add(new_msg)
        try:
            db.session.flush()
            if asset_id:
                claim_upload_asset(asset_id, socket_user_id, 'message', new_msg.id, allowed_asset_kinds)
            db.session.commit()
        except IntegrityError:
            # The client can retry through two transports at nearly the same
            # time. The unique key is the final idempotency guard; after the
            # winning transaction commits, acknowledge its message instead of
            # turning the harmless duplicate into a production 500.
            db.session.rollback()
            existing = Message.query.filter_by(
                sender_id=socket_user_id,
                client_message_id=client_message_id,
            ).first()
            if existing:
                return {"ok": True, "messageId": existing.id, "duplicate": True}
            current_app.logger.exception('Message idempotency insert failed without a stored duplicate')
            return {"ok": False, "error": "Message could not be saved", "retryable": True}
        except ValueError as error:
            db.session.rollback()
            return {"ok": False, "error": str(error), "retryable": False}

        payload = {
            "id": new_msg.id,
            "clientMessageId": new_msg.client_message_id,
            "senderId": new_msg.sender_id,
            "content": new_msg.content,
            "status": new_msg.status,
            "type": new_msg.type,
            "timestamp": iso_utc(new_msg.timestamp),
            "chatId": chat_id,
            "ttl": new_msg.ttl,
            "snapMode": bool(new_msg.snap_mode),
            "snapExpiresAt": iso_utc(new_msg.snap_expires_at),
            "replyToId": new_msg.reply_to_id,
            "replyContent": new_msg.reply_content,
            "replySenderName": new_msg.reply_sender_name,
            "editedAt": None,
            "deletedAt": None,
            "readAt": None,
            "deliveredAt": None,
            "reactions": {},
            "isPinned": False
        }

        # Reuse the participant rows fetched during authorization instead of
        # making another database round trip before broadcasting this message.
        any_recipient_online = False
        for participant in participants:
            if participant.user_id != socket_user_id and is_user_online(participant.user_id):
                any_recipient_online = True
                break

        if any_recipient_online:
            new_msg.status = 'delivered'
            new_msg.delivered_at = utc_now()
            db.session.commit()
            payload["status"] = 'delivered'
            payload["deliveredAt"] = iso_utc(new_msg.delivered_at)

        for participant in participants:
            socketio.emit('receive_message', payload, room=f"user_{participant.user_id}")
            if participant.user_id != socket_user_id and not is_user_online(participant.user_id):
                socketio.start_background_task(
                    send_push_notification, participant.user_id, 'CHEETCHAT',
                    'New encrypted message', f'/?chat={chat_id}'
                )

        return {"ok": True, "messageId": new_msg.id, "duplicate": False}

    @socketio.on('mark_read')
    def on_mark_read(data):
        user_id = get_socket_user_id()
        chat_id = data.get('chatId')
        if not user_id or not chat_id:
            return

        unread = Message.query.filter(
            Message.chat_id == chat_id,
            Message.sender_id != user_id,
            Message.status != 'read'
        ).all()

        if unread:
            for m in unread:
                m.status = 'read'
                m.read_at = utc_now()
                socketio.emit('message_status_update', {
                    "messageId": m.id,
                    "chatId": m.chat_id,
                    "status": 'read',
                    "readAt": iso_utc(m.read_at)
                }, room=f"user_{m.sender_id}")
            db.session.commit()

    @socketio.on('typing')
    def on_typing(data):
        user_id = get_socket_user_id()
        chat_id = data.get('chatId')
        if not user_id or not chat_id or not user_can_access_chat(user_id, chat_id):
            return
        user = db.session.get(User, user_id)
        socketio.emit('typing_update', {
            "chatId": chat_id,
            "userId": user_id,
            "username": user.username if user else "Someone",
            "isTyping": bool(data.get('isTyping'))
        }, room=str(chat_id), include_self=False)

    @socketio.on('live_note_update')
    def on_live_note_update(data):
        user_id = get_socket_user_id()
        if not isinstance(data, dict):
            return {'ok': False, 'error': 'Invalid live note'}
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError):
            return {'ok': False, 'error': 'Invalid chat'}
        content = data.get('content')
        kind = data.get('kind', 'text')
        if not user_id or not user_can_access_chat(user_id, chat_id):
            return {'ok': False, 'error': 'Forbidden'}
        if not isinstance(content, str) or len(content.encode('utf-8')) > 12_000 or not valid_encrypted_envelope(content):
            return {'ok': False, 'error': 'Live notes must use a valid encrypted envelope'}
        participants = get_chat_participant_ids(chat_id)
        if len(participants) == 2:
            other_id = next(participant_id for participant_id in participants if participant_id != user_id)
            if is_blocked(user_id, other_id) or is_blocked(other_id, user_id):
                return {'ok': False, 'error': 'Live notes are unavailable for this chat'}
        try:
            recipient_ids = set(json.loads(content).get('recipients', {}))
        except (TypeError, ValueError):
            return {'ok': False, 'error': 'Invalid encrypted live note'}
        if not {str(participant_id) for participant_id in participants}.issubset(recipient_ids):
            return {'ok': False, 'error': 'Encrypted live note is missing a participant'}
        if kind not in ('text', 'drawing'):
            return {'ok': False, 'error': 'Invalid live preview type'}
        if not allow_ephemeral_socket_event(user_id, chat_id, 'live-note', 40, 10):
            return {'ok': False, 'error': 'Live note is updating too quickly'}
        user = db.session.get(User, user_id)
        payload = {'chatId': chat_id, 'userId': user_id,
            'username': user.username if user else 'Someone', 'content': content, 'kind': kind}
        for participant_id in participants:
            if participant_id != user_id:
                socketio.emit('live_note_preview', payload, room=f'user_{participant_id}')
        return {'ok': True}

    @socketio.on('live_note_end')
    def on_live_note_end(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError, AttributeError):
            return {'ok': False, 'error': 'Invalid chat'}
        if not user_id or not user_can_access_chat(user_id, chat_id):
            return {'ok': False, 'error': 'Forbidden'}
        for participant_id in get_chat_participant_ids(chat_id):
            if participant_id != user_id:
                socketio.emit('live_note_end', {'chatId': chat_id, 'userId': user_id}, room=f'user_{participant_id}')
        return {'ok': True}

    def valid_snap_transfer(data, signal_type):
        if not isinstance(data, dict):
            return None
        user_id = get_socket_user_id()
        try:
            chat_id = int(data.get('chatId'))
            target_id = int(data.get('toUserId'))
            transfer_id = str(uuid.UUID(str(data.get('transferId'))))
        except (TypeError, ValueError, AttributeError):
            return None
        chat = db.session.get(Chat, chat_id)
        participants = get_chat_participant_ids(chat_id) if chat else []
        if (not user_id or not chat or not chat.snap_mode or chat.is_group
                or user_id not in participants or target_id not in participants or target_id == user_id
                or len(participants) != 2):
            return None
        if is_blocked(user_id, target_id) or is_blocked(target_id, user_id):
            return None
        if signal_type == 'offer':
            if not valid_session_description(data, 'offer', 'offer'):
                return None
            details = data.get('file')
            descriptor = data.get('descriptor')
            descriptor_recipients = descriptor.get('recipients') if isinstance(descriptor, dict) else None
            if (not isinstance(details, dict) or type(details.get('size')) is not int
                    or details['size'] < 1
                    or not isinstance(details.get('mime'), str) or not details['mime'].startswith('video/')
                    or not isinstance(descriptor, dict) or descriptor.get('url') != f'p2p://{transfer_id}'
                    or descriptor.get('type') != 'cheetchat/e2ee-media'
                    or not isinstance(descriptor.get('iv'), str) or len(descriptor['iv']) > 128
                    or not isinstance(descriptor_recipients, dict)
                    or not {str(participant_id) for participant_id in participants}.issubset(descriptor_recipients)
                    or any(not isinstance(key, str) or len(key) > 4096 for key in descriptor_recipients.values())):
                return None
            if descriptor.get('v') == 1 and descriptor.get('algorithm') == 'RSA-OAEP-256/AES-GCM':
                if details['size'] > 100 * 1024 * 1024:
                    return None
            elif descriptor.get('v') == 2 and descriptor.get('algorithm') == 'RSA-OAEP-256/AES-GCM-CHUNKED':
                size = descriptor.get('size')
                if (type(size) is not int or not 0 < size <= MAX_DIRECT_SNAP_VIDEO_BYTES
                        or len(descriptor['iv']) != 12 or descriptor.get('mime') != details['mime']
                        or details['size'] != size + 16 * ((size + SNAP_ENCRYPTION_CHUNK_BYTES - 1) // SNAP_ENCRYPTION_CHUNK_BYTES)):
                    return None
            else:
                return None
        elif not valid_session_description(data, 'answer', 'answer'):
            return None
        return user_id, chat_id, target_id, transfer_id

    @socketio.on('snap_transfer_offer')
    def on_snap_transfer_offer(data):
        parsed = valid_snap_transfer(data, 'offer')
        if not parsed:
            return {'ok': False, 'error': 'Direct Snap transfer is not available for this chat'}
        user_id, chat_id, target_id, transfer_id = parsed
        if not allow_ephemeral_socket_event(user_id, chat_id, 'snap-transfer', 6, 60):
            return {'ok': False, 'error': 'Too many direct Snap transfer attempts. Try again shortly.'}
        socketio.emit('snap_transfer_incoming', {
            'chatId': chat_id, 'transferId': transfer_id, 'fromUserId': user_id,
            'offer': data['offer'], 'file': data['file'], 'descriptor': data['descriptor'],
        }, room=f'user_{target_id}')
        return {'ok': True}

    @socketio.on('snap_transfer_answer')
    def on_snap_transfer_answer(data):
        parsed = valid_snap_transfer(data, 'answer')
        if not parsed:
            return {'ok': False, 'error': 'Invalid direct Snap transfer response'}
        user_id, chat_id, target_id, transfer_id = parsed
        socketio.emit('snap_transfer_answer', {
            'chatId': chat_id, 'transferId': transfer_id, 'fromUserId': user_id,
            'answer': data['answer'],
        }, room=f'user_{target_id}')
        return {'ok': True}

    @socketio.on('ring_chat_bell')
    def on_ring_chat_bell(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError, AttributeError):
            return {'ok': False, 'error': 'Invalid chat'}
        if not user_id or not user_can_access_chat(user_id, chat_id):
            return {'ok': False, 'error': 'Forbidden'}
        participant_ids = get_chat_participant_ids(chat_id)
        if len(participant_ids) != 2:
            return {'ok': False, 'error': 'Bell is available in one-to-one chats'}
        target_id = next((participant_id for participant_id in participant_ids if participant_id != user_id), None)
        if not target_id or is_blocked(user_id, target_id) or is_blocked(target_id, user_id):
            return {'ok': False, 'error': 'This person cannot be reached from this chat'}
        if not is_user_online(target_id):
            return {'ok': False, 'error': 'This person is offline'}
        if not allow_ephemeral_socket_event(user_id, chat_id, 'chat-bell', 1, 20):
            return {'ok': False, 'error': 'Wait a little before ringing again'}
        caller = db.session.get(User, user_id)
        raw_message = data.get('message', '') if isinstance(data, dict) else ''
        custom_message = ''.join(char for char in raw_message if char.isprintable()).strip()[:120] if isinstance(raw_message, str) else ''
        raw_voice = data.get('voiceData', '') if isinstance(data, dict) else ''
        voice_data = ''
        if raw_voice:
            allowed_voice = isinstance(raw_voice, str) and len(raw_voice) <= 410000 and raw_voice.startswith((
                'data:audio/webm;base64,', 'data:audio/ogg;base64,',
                'data:audio/mp4;base64,', 'data:audio/wav;base64,',
            )) and all(char.isalnum() or char in '+/=-:;,.' for char in raw_voice)
            if not allowed_voice:
                return {'ok': False, 'error': 'Voice clip must be a supported audio file under 300 KB'}
            voice_data = raw_voice
        if not custom_message and not voice_data:
            return {'ok': False, 'error': 'Add a message or record a voice clip'}
        payload = {'bellId': uuid.uuid4().hex, 'chatId': chat_id,
            'callerId': user_id, 'callerName': caller.username if caller else 'Your contact',
            'message': custom_message, 'voiceData': voice_data}
        socketio.emit('chat_bell_ringing', payload, room=f'user_{target_id}')
        return {'ok': True, 'message': 'Bell rang'}

    @socketio.on('set_snap_mode')
    def on_set_snap_mode(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError, AttributeError):
            return {"ok": False, "error": "Invalid chat"}
        if not user_id or not has_call_access(user_id, chat_id):
            return {"ok": False, "error": "Forbidden"}
        chat = db.session.get(Chat, chat_id)
        if not chat:
            return {"ok": False, "error": "Chat not found"}
        chat.snap_mode = data.get('enabled') is True
        snap_expires_at = None
        if not chat.snap_mode:
            snap_expires_at = utc_now() + datetime.timedelta(minutes=10)
            Message.query.filter(
                Message.chat_id == chat_id,
                Message.snap_mode.is_(True),
                Message.snap_expires_at.is_(None),
            ).update({Message.snap_expires_at: snap_expires_at}, synchronize_session=False)
        db.session.commit()
        initiator = db.session.get(User, user_id)
        payload = {
            "chatId": chat_id,
            "enabled": bool(chat.snap_mode),
            "snapExpiresAt": iso_utc(snap_expires_at),
            "initiatedBy": user_id,
            "initiatorName": initiator.username if initiator else "A participant",
        }
        # User rooms reach every participant even when that chat is not open.
        # This makes the privacy warning immediate on all connected devices.
        for participant_id in get_chat_participant_ids(chat_id):
            socketio.emit('snap_mode_update', payload, room=f"user_{participant_id}")
        return {"ok": True, **payload}

    @socketio.on('join_call')
    def on_join_call(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data['chatId'])
        except (KeyError, TypeError, ValueError):
            emit('call_error', {"error": "Invalid call data"})
            return

        if not user_id or not has_call_access(user_id, chat_id):
            emit('call_error', {"error": "Forbidden"})
            return

        room = f"call_{chat_id}"
        # Enforce the product limit on the server as well as in the UI. A set is
        # used because the Socket.IO manager can return namespace/socket tuples.
        participants = list(socketio.server.manager.get_participants('/', room))
        participant_sids = {item[0] if isinstance(item, tuple) else item for item in participants}
        if request.sid not in participant_sids and len(participant_sids) >= 10:
            emit('call_error', {
                "error": "This call is full (maximum 10 people).",
                "code": "CALL_FULL"
            })
            return

        join_room(room)
        active_record = CallRecord.query.filter(
            CallRecord.chat_id == chat_id,
            CallRecord.status == 'ringing',
            CallRecord.started_at >= utc_now() - datetime.timedelta(hours=2),
        ).order_by(CallRecord.started_at.desc()).first()
        if active_record and active_record.caller_id != user_id:
            active_record.status = 'active'
            active_record.answered_at = active_record.answered_at or utc_now()
            db.session.commit()
        socketio.emit('user_joined_call', {
            "userId": user_id,
            "socketId": request.sid,
            "participantCount": len(participant_sids) + 1
        }, room=room, include_self=False)

    @socketio.on('leave_call')
    def on_leave_call(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data['chatId'])
        except (KeyError, TypeError, ValueError):
            return

        if not user_id or not user_can_access_chat(user_id, chat_id):
            return

        room = f"call_{chat_id}"
        leave_room(room)
        active_record = CallRecord.query.filter(
            CallRecord.chat_id == chat_id,
            CallRecord.status.in_(('ringing', 'active')),
        ).order_by(CallRecord.started_at.desc()).first()
        if active_record and active_record.caller_id == user_id:
            active_record.status = 'ended'
            active_record.ended_at = utc_now()
            db.session.commit()
        socketio.emit('user_left_call', {"userId": user_id, "socketId": request.sid}, room=room, include_self=False)

    @socketio.on('transition_call')
    def on_transition_call(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data['chatId'])
            new_chat_id = int(data['newChatId'])
        except (KeyError, TypeError, ValueError):
            emit('call_error', {"error": "Invalid call transition"})
            return
        room = f"call_{chat_id}"
        members = socketio.server.manager.get_participants('/', room)
        member_sids = {item[0] if isinstance(item, tuple) else item for item in members}
        if (
            not user_id
            or request.sid not in member_sids
            or not user_can_access_chat(user_id, chat_id)
            or not user_can_access_chat(user_id, new_chat_id)
        ):
            emit('call_error', {"error": "Forbidden call transition"})
            return
        socketio.emit('call_transitioned', {"newChatId": new_chat_id}, room=room, include_self=False)

    @socketio.on('invite_to_call')
    def on_invite_to_call(data):
        user_id = get_socket_user_id()
        try:
            chat_id = int(data['chatId'])
            target_uid = int(data['userId'])
        except (KeyError, TypeError, ValueError):
            emit('call_error', {"error": "Invalid call invitation"})
            return
        room = f"call_{chat_id}"
        members = socketio.server.manager.get_participants('/', room)
        member_sids = {item[0] if isinstance(item, tuple) else item for item in members}
        if not user_id or request.sid not in member_sids or target_uid == user_id or is_blocked(user_id, target_uid) or not has_contact(user_id, target_uid):
            emit('call_error', {"error": "Forbidden call invitation"})
            return
        target = db.session.get(User, target_uid)
        if not target:
            emit('call_error', {"error": "User not found"})
            return
        _call_invites.grant(chat_id, target_uid)
        call_type = data.get('callType') if data.get('callType') in ('voice', 'video') else 'video'
        caller = db.session.get(User, user_id)
        call_users = [db.session.get(User, uid) for uid in get_chat_participant_ids(chat_id)]
        if not any(item and item.id == target_uid for item in call_users):
            call_users.append(target)
        socketio.emit('incoming_call', {
            "chatId": chat_id,
            "callerName": caller.username if caller else 'Unknown',
            "callerId": user_id,
            "callType": call_type,
            "isGroupCall": True,
            "callChat": {
                "id": chat_id, "name": "Group call", "isGroup": True,
                "participants": [{"id": item.id, "username": item.username, "avatar": item.avatar} for item in call_users if item]
            }
        }, room=f"user_{target_uid}")

    @socketio.on('offer')
    def on_offer(data):
        if not authorized_call_target(data) or not valid_session_description(data, 'offer', 'offer'):
            emit('call_error', {"error": "Forbidden signaling target"})
            return
        socketio.emit('offer', {
            'chatId': int(data['chatId']), 'to': data['to'], 'from': get_socket_user_id(),
            'fromSocket': request.sid, 'offer': data['offer'],
        }, room=data['to'])

    @socketio.on('answer')
    def on_answer(data):
        if not authorized_call_target(data) or not valid_session_description(data, 'answer', 'answer'):
            emit('call_error', {"error": "Forbidden signaling target"})
            return
        socketio.emit('answer', {
            'chatId': int(data['chatId']), 'to': data['to'], 'from': get_socket_user_id(),
            'fromSocket': request.sid, 'answer': data['answer'],
        }, room=data['to'])

    @socketio.on('ice_candidate')
    def on_ice_candidate(data):
        candidate = sanitized_candidate(data)
        if not authorized_call_target(data) or candidate is None:
            emit('call_error', {"error": "Forbidden signaling target"})
            return
        socketio.emit('ice_candidate', {
            'chatId': int(data['chatId']), 'to': data['to'],
            'fromSocket': request.sid, 'candidate': candidate,
        }, room=data['to'])

    @socketio.on('request_video_upgrade')
    def on_request_video_upgrade(data):
        if not authorized_call_target(data):
            return
        socketio.emit('request_video_upgrade', {
            'chatId': int(data['chatId']), 'fromSocket': request.sid,
        }, room=data['to'])

    @socketio.on('video_upgrade_accepted')
    def on_video_upgrade_accepted(data):
        if not authorized_call_target(data):
            return
        socketio.emit('video_upgrade_accepted', {
            'chatId': int(data['chatId']), 'fromSocket': request.sid,
        }, room=data['to'])

    @socketio.on('screen_share_started')
    def on_screen_share_started(data):
        if not authorized_call_target(data):
            return
        socketio.emit('screen_share_started', {
            'chatId': int(data['chatId']), 'fromSocket': request.sid,
        }, room=data['to'])

    @socketio.on('screen_share_stopped')
    def on_screen_share_stopped(data):
        if not authorized_call_target(data):
            return
        socketio.emit('screen_share_stopped', {
            'chatId': int(data['chatId']), 'fromSocket': request.sid,
        }, room=data['to'])

    @socketio.on('notify_ring')
    def on_notify_ring(data):
        caller_id = get_socket_user_id()
        try:
            chat_id = int(data['chatId'])
        except (KeyError, TypeError, ValueError):
            emit('call_error', {"error": "Invalid call data"})
            return

        if not caller_id or not user_can_access_chat(caller_id, chat_id):
            emit('call_error', {"error": "Forbidden"})
            return

        if not acquire_call_ring_cooldown(caller_id, chat_id):
            emit('ring_status', {
                "chatId": chat_id,
                "status": "ringing",
                "duplicate": True,
            })
            return

        caller = db.session.get(User, caller_id)
        participant_ids = get_chat_participant_ids(chat_id)
        call_type = data.get('callType') if data.get('callType') in ('voice', 'video') else 'video'
        call_record = CallRecord(
            chat_id=chat_id, caller_id=caller_id, call_type=call_type,
            status='ringing', started_at=utc_now(),
        )
        db.session.add(call_record)
        db.session.commit()
        
        # Check receiver presence
        other_uids = [uid for uid in participant_ids if uid != caller_id]
        is_recipient_online = any(is_user_online(uid) for uid in other_uids) if other_uids else False
        
        # Emit ring status to caller immediately
        emit('ring_status', {
            "chatId": chat_id,
            "status": "ringing" if is_recipient_online else "calling"
        })

        for uid in participant_ids:
            if uid != caller_id:
                socketio.emit('incoming_call', {
                    "chatId": chat_id,
                    "callerName": caller.username if caller else data.get('callerName', 'Unknown'),
                    "callerId": caller_id,
                    "callType": call_type
                }, room=f"user_{uid}")

        for uid in participant_ids:
            socketio.emit('call_started', {
                'chatId': chat_id, 'callerId': caller_id,
                'callType': call_type, 'callId': call_record.id,
                'timestamp': iso_utc(utc_now()),
            }, room=f"user_{uid}")

    @socketio.on('confirm_ring')
    def on_confirm_ring(data):
        peer_id = get_socket_user_id()
        try:
            caller_id = int(data['callerId'])
            chat_id = int(data['chatId'])
        except (KeyError, TypeError, ValueError):
            return
        participant_ids = get_chat_participant_ids(chat_id)
        if not peer_id or peer_id == caller_id or peer_id not in participant_ids or caller_id not in participant_ids:
            return
        recent_call = CallRecord.query.filter(
            CallRecord.chat_id == chat_id, CallRecord.caller_id == caller_id,
            CallRecord.status == 'ringing',
            CallRecord.started_at >= utc_now() - datetime.timedelta(minutes=2),
        ).first()
        if not recent_call:
            return
        socketio.emit('peer_ringing', {
            "chatId": chat_id, "peerId": peer_id, "callId": recent_call.id,
        }, room=f"user_{caller_id}")


    @socketio.on('game_move')
    def on_game_move(data):
        if not isinstance(data, dict):
            return
        user_id = get_socket_user_id()
        chat_id = data.get('chatId')
        if not user_id or not chat_id or not user_can_access_chat(user_id, chat_id):
            return
        game_code = data.get('gameCode')
        if not isinstance(game_code, str) or not game_code or len(game_code) > 32:
            return
        # Only relay the small, JSON-compatible state needed by built-in games.
        # This prevents clients from using the event as an unrestricted payload channel.
        import json
        try:
            if len(json.dumps(data, separators=(',', ':'))) > 12000:
                return
        except (TypeError, ValueError):
            return
        
        # Broadcast the move to all participants in this chat
        from models import ChatParticipant
        participants = ChatParticipant.query.filter_by(chat_id=chat_id).all()
        for participant in participants:
            socketio.emit('game_move_received', data, room=f"user_{participant.user_id}")

    @socketio.on('game_presence_join')
    def on_game_presence_join(data):
        user_id = get_socket_user_id()
        if not isinstance(data, dict) or not user_id:
            return
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError):
            return
        game_code = data.get('gameCode')
        if not isinstance(game_code, str) or not game_code or len(game_code) > 32 or not all(char.isalnum() or char in '-_' for char in game_code):
            return
        if not user_can_access_chat(user_id, chat_id):
            return
        room = game_room(chat_id, game_code)
        user = db.session.get(User, user_id)
        if not user:
            return
        join_room(room)
        with _game_presence_lock:
            _game_presence[room][request.sid] = {'userId': user_id, 'username': user.username, 'joinedAt': iso_utc(utc_now())}
        emit_game_presence(room)

    @socketio.on('game_presence_leave')
    def on_game_presence_leave(data):
        user_id = get_socket_user_id()
        if not isinstance(data, dict) or not user_id:
            return
        try:
            chat_id = int(data.get('chatId'))
        except (TypeError, ValueError):
            return
        game_code = data.get('gameCode')
        if not isinstance(game_code, str) or len(game_code) > 32:
            return
        room = game_room(chat_id, game_code)
        with _game_presence_lock:
            _game_presence.get(room, {}).pop(request.sid, None)
            if not _game_presence.get(room):
                _game_presence.pop(room, None)
        leave_room(room)
        emit_game_presence(room)
