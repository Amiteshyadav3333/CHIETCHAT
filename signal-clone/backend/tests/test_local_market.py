import hashlib
import hmac
from datetime import date, timedelta
from io import BytesIO

import pytest

from app import app, _rate_windows
from models import LocalListingDocument, User, db
from routes import local_market_bp, payments_bp


@pytest.fixture
def market(monkeypatch):
    _rate_windows.clear()
    with app.app_context():
        db.drop_all()
        db.create_all()
        for number in range(1, 4):
            db.session.add(User(username=f'User {number}', email=f'{number}@example.test', phone=f'900000000{number}'))
        db.session.commit()
    actor = {'user': 1, 'admin': None}
    monkeypatch.setenv('SELLER_KYC_ENCRYPTION_KEY', 'local-market-test-key-never-use-in-production')
    monkeypatch.setattr(local_market_bp, 'get_current_user_id', lambda: actor['user'])
    monkeypatch.setattr(local_market_bp, 'verify_admin_token', lambda: actor['admin'])
    monkeypatch.setattr(payments_bp, 'get_current_user_id', lambda: actor['user'])
    return app.test_client(), actor


def test_review_and_captured_checkout(market, monkeypatch):
    client, actor = market
    listings = '/api/business/local/listings'
    created = client.post(listings, json={'category': 'Car', 'name': 'City car', 'city': 'Delhi',
        'description': 'Four seats', 'dailyPaise': 100_000})
    assert created.status_code == 201
    listing = created.json['listing']['id']
    assert client.get(listings, query_string={'group': 'rentals'}).json['listings'] == []
    review = f'{listings}/{listing}/review'
    pdf = b'%PDF-1.7\nPrivate verification file\n'
    assert client.post(review, data={'identity': (BytesIO(pdf), 'id.pdf')}).status_code == 400
    assert client.post(review, data={kind: (BytesIO(pdf), f'{kind}.pdf')
        for kind in ('identity', 'registration', 'insurance')}).status_code == 200
    with app.app_context():
        encrypted = db.session.get(LocalListingDocument, (listing, 'identity')).content
        assert pdf not in encrypted
    admin = f'/api/admin/local/listings/{listing}'
    assert client.get(f'{admin}/documents/identity').status_code == 401
    actor['admin'] = 'reviewer@example.test'
    assert client.get(f'{admin}/documents/identity').data == pdf
    assert client.patch(admin, json={'decision': 'approved'}).status_code == 200
    assert 'documents' not in client.get(listings, query_string={'group': 'rentals'}).json['listings'][0]

    booking_path = '/api/business/local/bookings'
    starts = (date.today() + timedelta(days=2)).isoformat()
    ends = (date.today() + timedelta(days=3)).isoformat()
    request = {'listingId': listing, 'starts': starts, 'ends': ends, 'totalPaise': 1}
    actor['user'] = 2
    booking = client.post(booking_path, json=request).json['booking']
    assert booking['totalPaise'] == 200_000
    actor['user'] = 3
    assert client.get(booking_path).json['bookings'] == []
    assert client.post(f"{booking_path}/{booking['id']}/decision", json={'decision': 'accepted'}).status_code == 404
    overlap = client.post(booking_path, json=request).json['booking']
    actor['user'] = 1
    accepted = client.post(f"{booking_path}/{booking['id']}/decision", json={'decision': 'accepted'})
    assert accepted.status_code == 200
    assert client.post(f"{booking_path}/{overlap['id']}/decision", json={'decision': 'accepted'}).status_code == 409
    order = accepted.json['booking']['orderId']
    checkout = f'/api/marketplace/orders/{order}/checkout'
    monkeypatch.setenv('MARKETPLACE_CHECKOUT_ENABLED', 'true')
    monkeypatch.setattr(payments_bp, 'razorpay_credentials', lambda: ('rzp_test', 'test-secret'))
    monkeypatch.setattr(payments_bp, 'razorpay_credentials_ready', lambda: True)
    monkeypatch.setattr(payments_bp, 'razorpay_checkout_ready', lambda: True)
    monkeypatch.setattr(payments_bp, 'create_provider_order',
                        lambda amount, currency, receipt, notes: {'id': 'order_test', 'amount': amount, 'currency': currency})
    body = {'clientRequestId': 'local-booking-test-0001'}
    assert client.post(checkout, json=body).status_code == 404
    actor['user'] = 2
    started = client.post(checkout, json=body)
    assert started.status_code == 201
    payment = started.json['payment']
    assert client.post(checkout, json=body).json['payment']['id'] == payment['id']
    assert client.post(f"{booking_path}/{booking['id']}/decision", json={'decision': 'cancelled'}).status_code == 409
    verify = f"/api/payments/orders/{payment['id']}/verify"
    fields = {'razorpay_order_id': 'order_test', 'razorpay_payment_id': 'pay_test', 'razorpay_signature': 'invalid'}
    assert client.post(verify, json=fields).status_code == 400
    fields['razorpay_signature'] = hmac.new(b'test-secret', b'order_test|pay_test', hashlib.sha256).hexdigest()
    monkeypatch.setattr(payments_bp, 'fetch_provider_payment', lambda _: dict(
        id='pay_test', order_id='order_test', status='captured', amount=200_000, currency='INR'))
    assert client.post(verify, json=fields).json['status'] == 'captured'
    assert client.get(booking_path).json['bookings'][0]['paymentStatus'] == 'paid'


def test_india_search_falls_back_without_forwarding_identity(market, monkeypatch):
    from unittest.mock import Mock
    import requests

    client, _ = market
    fallback = Mock(status_code=200)
    fallback.json.return_value = {'results': [{'title': 'India', 'url': 'https://india.gov.in'},
                                             {'url': 'javascript:alert(1)'}]}
    provider = Mock(side_effect=[requests.ReadTimeout(), fallback])
    monkeypatch.setattr(local_market_bp.requests, 'get', provider)
    response = client.post('/api/business/local/search', json={
        'q': ' India ', 'category': 'all', 'session_token': 'never-forward-this',
    })
    assert response.status_code == 200
    assert response.headers['Cache-Control'] == 'no-store'
    assert [row['url'] for row in response.json['results']] == ['https://india.gov.in']
    assert provider.call_count == 2
    assert provider.call_args.args[0] == local_market_bp.INDIASEARCH_PROVIDERS[1][0]
    assert provider.call_args.kwargs['params'] == {'q': 'India', 'filter': 'all', 'limit': 20}


def test_professional_profiles_visibility_search_and_unique_visits(market):
    client, actor = market
    listings = '/api/business/local/listings'
    fields = {'category': 'Software engineer', 'name': 'Asha Digital', 'city': 'Pune',
              'description': 'Web development', 'dailyPaise': 345_000,
              'skills': 'React and Python', 'availability': 'Weekdays',
              'portfolio': ['https://example.com/work'], 'publicRequested': False}
    assert client.post(listings, json={**fields, 'portfolio': ['javascript:alert(1)']}).status_code == 400
    created = client.post(listings, json=fields)
    assert created.status_code == 201
    listing = created.json['listing']['id']
    path = f'{listings}/{listing}'
    pdf = b'%PDF-1.7\nPrivate identity for testing\n'
    assert client.post(f'{path}/review', data={'identity': (BytesIO(pdf), 'id.pdf')}).status_code == 200
    actor['admin'] = 'reviewer@example.test'
    assert client.patch(f'/api/admin/local/listings/{listing}', json={'decision': 'approved'}).status_code == 200

    actor['user'] = 2
    assert client.get(path).status_code == 404
    assert client.patch(path, json={'publicRequested': True}).status_code == 404
    actor['user'] = 1
    assert client.patch(path, json={'publicRequested': True}).json['listing']['active'] is True
    actor['user'] = 2
    result = client.get(listings, query_string={'group': 'all', 'q': 'hire software engineer React', 'city': 'pun'}).json
    assert len(result['listings']) == 1
    assert result['listings'][0]['details']['portfolio'] == fields['portfolio']
    assert result['listings'][0]['dailyPaise'] == fields['dailyPaise']
    assert 'visitors' not in result['listings'][0]
    for _ in range(2):
        assert client.post(path).status_code == 200
    actor['user'] = 1
    assert client.get(path).json['listing']['visitors'] == 1
    assert client.patch(path, json={**fields, 'dailyPaise': 123_000}).json['listing']['dailyPaise'] == 123_000
    actor['user'] = 2
    assert client.post(path).status_code == 404
