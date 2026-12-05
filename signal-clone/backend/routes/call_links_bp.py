"""Private guest call rooms. Guest credentials authorize only their assigned seat."""
import base64
import hashlib
import hmac
import os
import re
import secrets
import time

from flask import Blueprint, jsonify, request
from sqlalchemy import delete, update

from models import CallLink, CallLinkSeat, CallLinkSignal, User, db
from utils import get_current_user_id

call_links_bp = Blueprint('call_links', __name__, url_prefix='/api/call-links')
ROOM_TTL = 3600
SEAT_TIMEOUT = 40
SEAT_LIMIT = 6


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def matches(expected, value):
    return isinstance(value, str) and len(value) <= 100 and hmac.compare_digest(expected, digest(value))


def now():
    return int(time.time())


def body():
    request.max_content_length = 48 * 1024
    value = request.get_json(silent=True)
    return value if isinstance(value, dict) else {}


def error(message, status):
    return jsonify(error=message), status


def room_by_id(room_id):
    if re.fullmatch(r'[a-f0-9]{32}', room_id):
        return db.session.get(CallLink, room_id)
    return None


def lock_room(room):
    db.session.execute(update(CallLink).where(CallLink.id == room.id).values(revision=CallLink.revision + 1))
    db.session.refresh(room)
    return not room.ended and room.expires > now()


def guest_ice(seat):
    stun = os.getenv('STUN_URLS', 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478')
    servers = [{'urls': [item.strip() for item in stun.split(',') if item.strip()]}]
    turn_urls = [url.strip() for url in os.getenv('TURN_URLS', '').split(',')
                 if url.strip().lower().startswith(('turn:', 'turns:'))]
    secret = os.getenv('TURN_SECRET', '').strip()
    if turn_urls and secret:
        username = f'{now() + ROOM_TTL}:guest-{seat}'
        credential = base64.b64encode(hmac.digest(secret.encode(), username.encode(), 'sha1')).decode()
        servers.append({'urls': turn_urls,
                        'username': username, 'credential': credential})
    return servers


@call_links_bp.post('')
def create_link():
    owner = get_current_user_id()
    if not owner:
        return error('Sign in to create a call link.', 401)
    kind = body().get('kind')
    if kind not in ('voice', 'video'):
        return error('Choose an audio or video call.', 400)
    # Serialize room creation per host and clean a bounded batch of expired rooms.
    db.session.execute(update(User).where(User.id == owner).values(id=User.id))
    expired = [row.id for row in CallLink.query.filter(CallLink.expires <= now()).limit(40)]
    if expired:
        for model in (CallLinkSignal, CallLinkSeat):
            db.session.execute(delete(model).where(model.room_id.in_(expired)))
        db.session.execute(delete(CallLink).where(CallLink.id.in_(expired)))
    if CallLink.query.filter_by(owner_id=owner, ended=False).filter(CallLink.expires > now()).count() >= 4:
        return error('You already have four active call links.', 429)
    invite = secrets.token_urlsafe(32)
    room = CallLink(id=secrets.token_hex(16), owner_id=owner, invite_hash=digest(invite), kind=kind, expires=now() + ROOM_TTL)
    db.session.add(room)
    db.session.commit()
    return jsonify(roomId=room.id, invite=invite, expires=room.expires), 201


def enroll(room, name, host):
    if not lock_room(room):
        return error('This call has ended or expired.', 410)
    if host:
        for prior in CallLinkSeat.query.filter_by(room_id=room.id, host=True, status='admitted').all():
            prior.status = 'removed'
        if CallLinkSeat.query.filter_by(room_id=room.id, host=True).count() >= 12:
            return error('Create a new call link to reopen this call.', 429)
    else:
        guests = CallLinkSeat.query.filter_by(room_id=room.id, host=False).filter(
            CallLinkSeat.status.in_(('waiting', 'admitted')), CallLinkSeat.seen > now() - SEAT_TIMEOUT).count()
        if guests >= SEAT_LIMIT - 1:
            return error('This call is full.', 409)
        total = CallLinkSeat.query.filter_by(room_id=room.id, host=False).count()
        if total >= 60:
            return error('This link has reached its join limit.', 429)
    secret = secrets.token_urlsafe(32)
    seat = CallLinkSeat(id=secrets.token_hex(16), room_id=room.id, secret_hash=digest(secret),
                        name=name, host=host, status='admitted' if host else 'waiting', seen=now())
    db.session.add(seat)
    db.session.commit()
    return jsonify(id=seat.id, secret=secret, kind=room.kind, host=host)


@call_links_bp.post('/<room_id>/preview')
def preview(room_id):
    room = room_by_id(room_id)
    credential = body().get('invite')
    owner = bool(room and room.owner_id == get_current_user_id())
    if not room or not (owner if credential == 'host' else matches(room.invite_hash, credential)):
        return error('This call link is invalid or requires the host account.', 404)
    if room.ended or room.expires <= now():
        return error('This call has ended or expired.', 410)
    return jsonify(kind=room.kind, host=owner)


@call_links_bp.post('/<room_id>/host')
def join_host(room_id):
    room = room_by_id(room_id)
    owner = get_current_user_id()
    if not room or not owner or room.owner_id != owner:
        return error('Sign in as the host to open this call.', 403)
    user = db.session.get(User, owner)
    return enroll(room, user.username[:60], True)


@call_links_bp.post('/<room_id>/join')
def join_guest(room_id):
    room = room_by_id(room_id)
    data = body()
    if not room or not matches(room.invite_hash, data.get('invite')):
        return error('This call link is invalid.', 404)
    name = data.get('name')
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
        return error('Enter a display name.', 400)
    return enroll(room, name.strip(), False)


def authorized_seat(room_id):
    room = room_by_id(room_id)
    if not room:
        return None, None, error('Call not found.', 404)
    if room.ended or room.expires <= now():
        return room, None, error('This call has ended or expired.', 410)
    seat_id, sep, secret = request.headers.get('X-Call-Seat', '').partition('.')
    seat = db.session.get(CallLinkSeat, seat_id) if sep and re.fullmatch(r'[a-f0-9]{32}', seat_id) else None
    if not seat or seat.room_id != room.id or not matches(seat.secret_hash, secret):
        return room, None, error('Join the call again.', 403)
    if seat.status in ('removed', 'left') or seat.seen <= now() - SEAT_TIMEOUT:
        return room, None, error('You are no longer in this call.', 410)
    return room, seat, None


@call_links_bp.get('/<room_id>/state')
def room_state(room_id):
    room, seat, failure = authorized_seat(room_id)
    if failure:
        return failure
    timestamp = now()
    if timestamp - seat.seen >= 8:
        seat.seen = timestamp
        db.session.commit()
    active = CallLinkSeat.query.filter_by(room_id=room.id).filter(CallLinkSeat.seen > timestamp - SEAT_TIMEOUT)
    participants = active.filter_by(status='admitted').all() if seat.status == 'admitted' else []
    waiting = active.filter_by(status='waiting').all() if seat.host else []
    cursor = min(max(request.args.get('after', 0, type=int), 0), 2**31 - 1)
    signals = CallLinkSignal.query.filter_by(room_id=room.id, target=seat.id).filter(
        CallLinkSignal.id > cursor, CallLinkSignal.created >= timestamp - 40).order_by(CallLinkSignal.id).limit(150)
    return jsonify(status=seat.status,
        participants=[dict(id=row.id, name=row.name, host=row.host) for row in participants],
        waiting=[dict(id=row.id, name=row.name) for row in waiting],
        signals=[dict(id=row.id, fromId=row.source, **row.payload) for row in signals] if seat.status == 'admitted' else [],
        iceServers=guest_ice(seat.id) if seat.status == 'admitted' and request.args.get('ice') == '1' else [])


@call_links_bp.post('/<room_id>/action')
def room_action(room_id):
    room, seat, failure = authorized_seat(room_id)
    if failure:
        return failure
    data = body()
    action = data.get('action')
    if not lock_room(room):
        return error('This call has ended.', 410)
    db.session.refresh(seat)
    if seat.status not in ('waiting', 'admitted'):
        return error('You are no longer in the call.', 410)
    if action == 'leave':
        seat.status = 'left'
    elif action == 'end' and seat.host:
        room.ended = True
        CallLinkSignal.query.filter_by(room_id=room.id).delete()
    elif action in ('admit', 'remove', 'signal'):
        target_id = data.get('target')
        target = db.session.get(CallLinkSeat, target_id) if isinstance(target_id, str) and re.fullmatch(r'[a-f0-9]{32}', target_id) else None
        if not target or target.room_id != room.id or target.id == seat.id or target.seen <= now() - SEAT_TIMEOUT:
            return error('Participant unavailable.', 404)
        if action in ('admit', 'remove'):
            if not seat.host or target.host or target.status not in ('waiting', 'admitted'):
                return error('Only the host can manage admission.', 403)
            target.status = 'admitted' if action == 'admit' else 'removed'
        else:
            if seat.status != 'admitted' or target.status != 'admitted':
                return error('The host must admit both participants.', 403)
            kind, value = data.get('type'), data.get('value')
            valid = isinstance(value, dict) and (
                (kind == 'description' and value.get('type') in ('offer', 'answer')
                 and isinstance(value.get('sdp'), str) and len(value['sdp']) <= 32000)
                or (kind == 'candidate' and isinstance(value.get('candidate'), str)
                    and len(value['candidate']) <= 2000))
            if not valid:
                return error('Invalid call signal.', 400)
            signals = CallLinkSignal.query.filter_by(room_id=room.id)
            signals.filter(CallLinkSignal.created < now() - 40).delete()
            if signals.filter_by(source=seat.id).count() >= 500:
                return error('Call signaling is busy. Try again.', 429)
            db.session.add(CallLinkSignal(room_id=room.id, source=seat.id, target=target.id,
                                          payload={'type': kind, 'value': value}, created=now()))
    else:
        return error('Action unavailable.', 403)
    db.session.commit()
    return jsonify(ok=True)
