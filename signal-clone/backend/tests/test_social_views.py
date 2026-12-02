import pytest

from app import app, _rate_windows
from models import Block, Follow, SocialPost, User, db
from routes import social_bp


@pytest.fixture
def social(monkeypatch):
    _rate_windows.clear()
    with app.app_context():
        db.drop_all()
        db.create_all()
        for number in range(1, 4):
            db.session.add(User(username=f'User {number}', email=f'{number}@example.test', phone=f'900000000{number}'))
        db.session.flush()
        db.session.add(SocialPost(user_id=1, media_type='video', media_url='https://example.com/video.mp4'))
        db.session.commit()
    actor = {'user': 2}
    monkeypatch.setattr(social_bp, 'get_current_user_id', lambda: actor['user'])
    return app.test_client(), actor


def test_social_views_and_owner_profile_stats(social):
    client, actor = social
    post = '/api/social/posts/1/views'
    profile = '/api/social/users/1'
    assert client.post(post, json={'kind': 'post'}).json == {'viewsCount': 1, 'videoViewsCount': 0}
    for _ in range(2):
        assert client.post(post, json={'kind': 'video'}).json == {'viewsCount': 1, 'videoViewsCount': 1}
        assert 'profileVisitors' not in client.get(profile).json['user']
    actor['user'] = 1
    assert client.post(post, json={'kind': 'video'}).json == {'viewsCount': 1, 'videoViewsCount': 1}
    owner = client.get(profile).json
    assert owner['user']['profileVisitors'] == 1
    assert owner['posts'][0]['viewsCount'] == 1
    assert owner['posts'][0]['videoViewsCount'] == 1


def test_private_and_blocked_users_and_retired_feeds(social):
    client, actor = social
    post = '/api/social/posts/1/views'
    profile = '/api/social/users/1'
    with app.app_context():
        db.session.get(User, 1).is_profile_private = True
        db.session.commit()
    assert client.post(post, json={'kind': 'post'}).status_code == 404
    assert client.get(profile).json['privateProfileLocked'] is True
    with app.app_context():
        db.session.add(Follow(follower_id=2, followed_id=1))
        db.session.add(Block(blocker_id=1, blocked_id=3))
        db.session.commit()
    assert client.post(post, json={'kind': 'post'}).status_code == 200
    client.get(profile)
    actor['user'] = 3
    assert client.get(profile).status_code == 404
    assert client.post(post, json={'kind': 'post'}).status_code == 404
    actor['user'] = 1
    assert client.get(profile).json['user']['profileVisitors'] == 1
    assert client.get('/api/social/posts?feed=following').status_code == 400
    assert client.get('/api/social/channels').status_code == 404


def test_older_profile_posts_keep_their_view_counts(social):
    client, actor = social
    actor['user'] = 1
    with app.app_context():
        db.session.get(SocialPost, 1).views_count = 7
        db.session.add_all(SocialPost(user_id=1, caption=f'Post {number}') for number in range(30))
        db.session.commit()
    profile = '/api/social/users/1'
    first_page = client.get(profile).json
    assert len(first_page['posts']) == 30
    older = client.get(profile, query_string={'before': first_page['nextPostCursor']}).json
    assert [(item['id'], item['viewsCount']) for item in older['posts']] == [(1, 7)]
    assert older['nextPostCursor'] is None
