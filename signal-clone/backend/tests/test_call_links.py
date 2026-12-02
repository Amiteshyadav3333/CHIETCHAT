from app import app, _rate_windows
from models import CallLink, User, db
from routes import call_links_bp


def test_guest_call_signaling_and_admission(monkeypatch):
    _rate_windows.clear()
    with app.app_context():
        db.drop_all()
        db.create_all()
        db.session.add(User(username='Host', email='host@example.test', phone='9000000001'))
        db.session.commit()
    actor = {'id': None}
    monkeypatch.setattr(call_links_bp, 'get_current_user_id', lambda: actor['id'])
    monkeypatch.setenv('TURN_URLS', 'turn:relay.example.test:3478')
    monkeypatch.setenv('TURN_SECRET', 'local-test-turn-secret')
    client = app.test_client()
    assert client.post('/api/call-links', json={'kind': 'video'}).status_code == 401
    actor['id'] = 1
    created = client.post('/api/call-links', json={'kind': 'video'})
    assert created.status_code == 201
    link = created.json
    root = f"/api/call-links/{link['roomId']}"
    with app.app_context():
        assert db.session.get(CallLink, link['roomId']).invite_hash != link['invite']
    client.set_cookie(app.config['AUTH_COOKIE_NAME'], 'session')
    client.set_cookie('cheetchat_csrf', 'fresh-csrf')
    assert client.post(root + '/preview', json={'invite': link['invite']}).json == {'host': True, 'kind': 'video'}
    assert client.post(root + '/host', json={}).status_code == 403
    host = client.post(root + '/host', json={}, headers={'X-CSRF-Token': 'fresh-csrf'}).json
    client.delete_cookie(app.config['AUTH_COOKIE_NAME'])
    client.delete_cookie('cheetchat_csrf')
    actor['id'] = None
    assert client.post(root + '/host', json={}).status_code == 403
    assert client.post(root + '/preview', json={'invite': 'host'}).status_code == 404
    assert client.post(root + '/preview', json={'invite': link['invite']}).json == {'host': False, 'kind': 'video'}
    assert client.post(root + '/join', json={'name': 'Guest', 'invite': 'wrong'}).status_code == 404

    def join(name):
        response = client.post(root + '/join', json={'name': name, 'invite': link['invite']})
        assert response.status_code == 200
        return response.json

    def headers(seat):
        return {'X-Call-Seat': f"{seat['id']}.{seat['secret']}"}

    def state(seat, query=''):
        return client.get(root + '/state' + query, headers=headers(seat))

    def action(seat, verb, **values):
        return client.post(root + '/action', json={'action': verb, **values}, headers=headers(seat))

    first, second = join('First guest'), join('Second guest')
    assert state(first, '?ice=1').json['iceServers'] == []
    assert state(first).json['participants'] == []
    assert len(state(host).json['waiting']) == 2
    assert action(first, 'admit', target=second['id']).status_code == 403
    assert action(first, 'signal', target=host['id'], type='candidate', value={'candidate': 'candidate:test'}).status_code == 403
    for guest in (first, second):
        assert action(host, 'admit', target=guest['id']).status_code == 200
    assert len(state(first).json['participants']) == 3
    assert state(first, '?ice=1').json['iceServers'][1]['username'].endswith(f"guest-{first['id']}")
    assert action(first, 'signal', target=second['id'], type='description',
                  value={'type': 'offer', 'sdp': 'v=0\r\n'}).status_code == 200
    assert state(host).json['signals'] == []
    signal, = state(second).json['signals']
    assert signal['fromId'] == first['id']
    assert state(second, f"?after={signal['id']}").json['signals'] == []
    assert action(second, 'leave').status_code == 200
    assert state(second).status_code == 410
    assert action(first, 'end').status_code == 403
    assert action(host, 'end').status_code == 200
    assert state(first).status_code == 410
    assert client.post(root + '/join', json={'name': 'Guest', 'invite': link['invite']}).status_code == 410
