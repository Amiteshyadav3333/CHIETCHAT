"""Local hiring and rental listings, private evidence and payment-order handoff."""
from datetime import date, datetime
from io import BytesIO
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import requests

from flask import Blueprint, jsonify, request, send_file
from sqlalchemy import func, or_
from werkzeug.utils import secure_filename

from models import LocalBooking, LocalListing, LocalListingDocument, LocalReviewAudit, MarketplaceOrder, db, utc_now
from routes.admin_bp import verify_admin_token
from seller_kyc import SellerKycUnavailable, decrypt_private_bytes, encrypt_private_bytes
from utils import get_current_user_id, validate_upload

local_market_bp = Blueprint('local_market', __name__)
local_review_bp = Blueprint('local_review', __name__)
CATEGORIES = {
    'work': ('Home help', 'General labour', 'Car driver', 'Truck driver', 'Tractor driver', 'Bus driver'),
    'rentals': ('Bike', 'Scooter', 'Car', 'Truck', 'Tractor', 'Bus'),
}
DOCUMENT_LIMIT = 1 * 1024 * 1024


def required_documents(category):
    if category in CATEGORIES['rentals']:
        return ('identity', 'registration', 'insurance')
    return ('identity', 'driving_licence') if category.endswith(' driver') else ('identity',)


def listing_payload(listing, private=False):
    result = dict(id=listing.id, ownerId=listing.owner_id, category=listing.category,
                  name=listing.name, city=listing.city, description=listing.description,
                  dailyPaise=listing.daily_paise)
    if private:
        docs = LocalListingDocument.query.filter_by(listing_id=listing.id).all()
        result.update(active=listing.active, status=listing.review_status, note=listing.review_note,
                      required=required_documents(listing.category), documents=[doc.kind for doc in docs])
    return result


def lock_listing(listing_id):
    # The write acquires a row lock in PostgreSQL and a write lock in SQLite.
    LocalListing.query.filter_by(id=listing_id).update(
        {LocalListing.revision: LocalListing.revision + 1}, synchronize_session=False,
    )
    return db.session.get(LocalListing, listing_id, populate_existing=True)


def booking_payload(booking, listing, order):
    return dict(id=booking.id, name=listing.name, ownerId=listing.owner_id, buyerId=booking.buyer_id,
                starts=booking.starts.isoformat(), ends=booking.ends.isoformat(), totalPaise=booking.total_paise,
                status=booking.status, orderId=booking.order_id, paymentStatus=order.status if order else None)


def error(message, status=400):
    return jsonify(error=message), status


@local_market_bp.route('/api/business/local/listings', methods=['GET', 'POST'])
def listings():
    user = get_current_user_id()
    if not user:
        return error('Sign in to continue.', 401)
    if request.method == 'GET':
        group = request.args.get('group', 'work')
        if group not in CATEGORIES:
            return error('Invalid marketplace section.')
        city = request.args.get('city', '').strip()[:80]
        category = request.args.get('category', '').strip()
        query = LocalListing.query.filter(LocalListing.category.in_(CATEGORIES[group]),
            LocalListing.active.is_(True), LocalListing.review_status == 'approved')
        if city:
            query = query.filter(func.lower(LocalListing.city) == city.lower())
        if category:
            query = query.filter_by(category=category)
        rows = query.order_by(LocalListing.id.desc()).limit(80)
        mine = LocalListing.query.filter(LocalListing.owner_id == user, LocalListing.category.in_(CATEGORIES[group])).limit(50)
        return jsonify(listings=[listing_payload(row) for row in rows], mine=[listing_payload(row, True) for row in mine],
                       categories=CATEGORIES[group])
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return error('Expected listing details.')
    category, daily = data.get('category'), data.get('dailyPaise')
    if category not in (*CATEGORIES['work'], *CATEGORIES['rentals']) or type(daily) is not int or not 100 <= daily <= 10_000_000:
        return error('Select a category and a daily rate from ₹1 to ₹100,000.')
    values = {}
    for key, size in (('name', 80), ('city', 80), ('description', 1000)):
        value = data.get(key)
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= size:
            return error(f'Enter a valid {key}.')
        values[key] = value.strip()
    if LocalListing.query.filter_by(owner_id=user).count() >= 50:
        return error('Listing limit reached.', 409)
    row = LocalListing(owner_id=user, category=category, daily_paise=daily, **values)
    db.session.add(row)
    db.session.commit()
    return jsonify(listing=listing_payload(row, True)), 201


@local_market_bp.post('/api/business/local/listings/<int:listing_id>/review')
def submit_documents(listing_id):
    user = get_current_user_id()
    if not user:
        return error('Sign in to continue.', 401)
    row = lock_listing(listing_id)
    if not row or row.owner_id != user:
        return error('Listing not found.', 404)
    if row.review_status not in ('draft', 'rejected'):
        return error('This listing is already submitted.', 409)
    required = required_documents(row.category)
    request.max_content_length = len(required) * DOCUMENT_LIMIT + 64 * 1024
    documents = []
    try:
        for kind in required:
            upload = request.files.get(kind)
            if not upload or not upload.filename:
                return error(f'Upload the {kind.replace("_", " ")} document.')
            validate_upload(upload, {'image', 'document'}, DOCUMENT_LIMIT)
            filename = secure_filename(upload.filename)[-160:]
            if not filename.lower().endswith(('.pdf', '.jpg', '.jpeg', '.png')):
                return error('Use PDF, JPG or PNG.')
            upload.stream.seek(0)
            content = encrypt_private_bytes(upload.read(), f'local-document:{row.id}:{kind}')
            documents.append(LocalListingDocument(listing_id=row.id, kind=kind, filename=filename, content=content))
    except ValueError as exc:
        return error(str(exc))
    except SellerKycUnavailable as exc:
        return error(str(exc), 503)
    for document in documents:
        db.session.merge(document)
    row.review_status, row.review_note = 'pending', None
    db.session.commit()
    return jsonify(listing=listing_payload(row, True))


@local_market_bp.post('/api/business/local/listings/<int:listing_id>/unpublish')
def unpublish(listing_id):
    user = get_current_user_id()
    if not user:
        return error('Sign in to continue.', 401)
    row = lock_listing(listing_id)
    if not row or row.owner_id != user:
        return error('Listing not found.', 404)
    row.active = False
    db.session.commit()
    return jsonify(listing=listing_payload(row, True))


@local_market_bp.route('/api/business/local/bookings', methods=['GET', 'POST'])
def bookings():
    user = get_current_user_id()
    if not user:
        return error('Sign in to continue.', 401)
    if request.method == 'GET':
        rows = db.session.query(LocalBooking, LocalListing, MarketplaceOrder).join(
            LocalListing, LocalListing.id == LocalBooking.listing_id).outerjoin(
            MarketplaceOrder, MarketplaceOrder.id == LocalBooking.order_id).filter(
            or_(LocalListing.owner_id == user, LocalBooking.buyer_id == user)).order_by(LocalBooking.id.desc()).limit(100)
        return jsonify(bookings=[booking_payload(*row) for row in rows])
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return error('Expected booking details.')
    listing_id = data.get('listingId')
    if type(listing_id) is not int or not 0 < listing_id <= 2**31 - 1:
        return error('Select a listing.')
    try:
        starts, ends = [date.fromisoformat(data[key]) for key in ('starts', 'ends')]
    except (ValueError, TypeError, KeyError):
        return error('Enter both dates.')
    today = datetime.now(ZoneInfo('Asia/Kolkata')).date()
    if starts < today or ends < starts or (ends - starts).days > 30:
        return error('Select up to 31 days starting today or later.')
    listing = lock_listing(listing_id)
    if not listing or not listing.active or listing.review_status != 'approved':
        return error('This listing is unavailable.', 404)
    if listing.owner_id == user:
        return error('You cannot book your own listing.')
    conflicts = LocalBooking.query.filter(LocalBooking.listing_id == listing.id, LocalBooking.starts <= ends, LocalBooking.ends >= starts)
    if conflicts.filter(or_(LocalBooking.status == 'accepted',
          (LocalBooking.status == 'pending') & (LocalBooking.buyer_id == user))).first():
        return error('An existing booking overlaps these dates.', 409)
    booking = LocalBooking(listing_id=listing.id, buyer_id=user, starts=starts, ends=ends,
                           total_paise=listing.daily_paise * ((ends - starts).days + 1))
    db.session.add(booking)
    db.session.commit()
    return jsonify(booking=booking_payload(booking, listing, None)), 201


@local_market_bp.post('/api/business/local/bookings/<int:booking_id>/decision')
def decide(booking_id):
    user = get_current_user_id()
    if not user:
        return error('Sign in to continue.', 401)
    booking = db.session.get(LocalBooking, booking_id)
    if not booking:
        return error('Booking not found.', 404)
    listing = lock_listing(booking.listing_id)
    db.session.refresh(booking)
    if user not in (listing.owner_id, booking.buyer_id):
        return error('Booking not found.', 404)
    data = request.get_json(silent=True)
    decision = data.get('decision') if isinstance(data, dict) else None
    if decision == 'cancelled' and booking.status == 'accepted':
        order = MarketplaceOrder.query.filter_by(id=booking.order_id).with_for_update().first()
        if not order or order.payment_order_id or order.status != 'awaiting_payment':
            return error('Checkout has started. Use payment support for cancellations or refunds.', 409)
        order.status, booking.status = 'cancelled', 'cancelled'
        db.session.commit()
        return jsonify(booking=booking_payload(booking, listing, order))
    if booking.status != 'pending':
        return error('This request has already been handled.', 409)
    if decision == 'cancelled':
        booking.status = decision
    elif user != listing.owner_id or decision not in ('accepted', 'declined'):
        return error('This action is unavailable.', 403)
    else:
        if decision == 'accepted':
            if not listing.active or booking.starts < datetime.now(ZoneInfo('Asia/Kolkata')).date():
                return error('This listing or date is unavailable.', 409)
            if LocalBooking.query.filter(LocalBooking.listing_id == listing.id, LocalBooking.status == 'accepted',
                                         LocalBooking.starts <= booking.ends, LocalBooking.ends >= booking.starts).first():
                return error('These dates are already booked.', 409)
            order = MarketplaceOrder(buyer_id=booking.buyer_id, seller_id=listing.owner_id,
                delivery_mode='local_service', subtotal_paise=booking.total_paise, total_paise=booking.total_paise)
            db.session.add(order)
            db.session.flush()
            booking.order_id = order.id
        booking.status = decision
    db.session.commit()
    return jsonify(booking=booking_payload(booking, listing, db.session.get(MarketplaceOrder, booking.order_id) if booking.order_id else None))


@local_review_bp.get('/api/admin/local/listings')
def review_queue():
    if not verify_admin_token():
        return error('Unauthorized.', 401)
    rows = LocalListing.query.filter_by(review_status='pending').order_by(LocalListing.id).limit(100)
    return jsonify(listings=[listing_payload(row, True) for row in rows]), 200, {'Cache-Control': 'no-store'}


@local_review_bp.get('/api/admin/local/listings/<int:listing_id>/documents/<kind>')
def read_document(listing_id, kind):
    reviewer = verify_admin_token()
    if not reviewer:
        return error('Unauthorized.', 401)
    doc = db.session.get(LocalListingDocument, (listing_id, kind))
    if not doc:
        return error('Document not found.', 404)
    try:
        raw = decrypt_private_bytes(doc.content, f'local-document:{listing_id}:{kind}')
    except SellerKycUnavailable as exc:
        return error(str(exc), 503)
    db.session.add(LocalReviewAudit(listing_id=listing_id, reviewer=reviewer, action='downloaded', document_kind=kind))
    db.session.commit()
    response = send_file(BytesIO(raw), as_attachment=True, download_name=doc.filename,
                         mimetype='application/octet-stream', max_age=0)
    response.headers.update({'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff'})
    return response


@local_review_bp.patch('/api/admin/local/listings/<int:listing_id>')
def review_listing(listing_id):
    reviewer = verify_admin_token()
    if not reviewer:
        return error('Unauthorized.', 401)
    row = lock_listing(listing_id)
    if not row or row.review_status != 'pending':
        return error('Pending listing not found.', 404)
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    decision, note = data.get('decision'), data.get('note', '')
    if decision not in ('approved', 'rejected') or not isinstance(note, str) or len(note) > 500 or (decision == 'rejected' and not note.strip()):
        return error('Select a decision and give a reason for rejection.')
    if decision == 'approved' and not set(required_documents(row.category)).issubset(
        {doc.kind for doc in LocalListingDocument.query.filter_by(listing_id=row.id)}
    ):
        return error('Required documents are missing.', 409)
    row.active, row.review_status = decision == 'approved', decision
    row.review_note, row.reviewed_by, row.reviewed_at = note.strip(), reviewer, utc_now()
    db.session.add(LocalReviewAudit(listing_id=row.id, reviewer=reviewer, action=decision))
    db.session.commit()
    return jsonify(listing=listing_payload(row, True))


INDIASEARCH_PROVIDERS = (
    ('https://indiasearch.onrender.com/search', (8, 16)),
    ('https://indiasearch-production.up.railway.app/search', (8, 15)),
)


def search_result_url(value):
    if not isinstance(value, str) or len(value) > 2048:
        return None
    try:
        parsed = urlsplit(value)
    except ValueError:
        return None
    if parsed.scheme == 'https' and parsed.hostname and not parsed.username and not parsed.password:
        return value
    return None


@local_market_bp.post('/api/business/local/search')
def search_india():
    if not get_current_user_id():
        return error('Sign in to continue.', 401)
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return error('Enter a search.')
    query, category = data.get('q'), data.get('category', 'all')
    if not isinstance(query, str) or not 2 <= len(query.strip()) <= 250 or category not in ('all', 'images', 'videos', 'news'):
        return error('Enter 2 to 250 search characters.')
    params = {'q': query.strip(), 'filter': category, 'limit': 20}
    for endpoint, timeout in INDIASEARCH_PROVIDERS:
        try:
            response = requests.get(endpoint, params=params, timeout=timeout, allow_redirects=False)
            if response.status_code != 200:
                continue
            payload = response.json()
            if not isinstance(payload, dict):
                continue
            if payload.get('requires_age_verification'):
                return error('IndiaSearch restricts this query.', 403)
            rows = payload.get('results')
            if payload.get('error') or not isinstance(rows, list):
                continue
        except (requests.RequestException, ValueError):
            continue

        results = []
        for row in rows[:20]:
            if not isinstance(row, dict):
                continue
            link = search_result_url(row.get('url'))
            artwork = next((url for key in ('image', 'thumbnail', 'thumbnailUrl', 'image_url')
                            if (url := search_result_url(row.get(key)))), None)
            url = (artwork or link) if category == 'images' else link
            if url:
                results.append(dict(url=url, thumbnail=artwork,
                                    title=str(row.get('title') or urlsplit(url).hostname)[:250],
                                    snippet=str(row.get('snippet') or '')[:500]))
        return jsonify(results=results), 200, {'Cache-Control': 'no-store'}
    return error('IndiaSearch is temporarily unavailable. Try again in a moment.', 503)
