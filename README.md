# Ducor (CHIETCHAT)

Ducor combines private end-to-end encrypted messaging, audio and video calls, social posts, reels, stories, local shopping, payments, and live podcasting. CHIETCHAT is the GitHub repository for the app.

[Open Ducor](https://chat.indiasearch.site)

## Latest application changes

The [latest application branch](https://github.com/Amiteshyadav3333/CHIETCHAT/tree/fix/call-link-host-and-copy) contains these updates ahead of the default branch.

| Update | What changed |
| --- | --- |
| Profile ID login | Sign in with your unique profile handle and password. The leading `@` is optional. Email and password still work. Both methods share the account's failed-attempt counter and send verification codes to the registered email when required. |
| Guest call links | Create and copy a shareable audio or video call link from Settings → Call Links, a profile, or chat contact info. Guests open the link in a browser, enter a name, allow microphone and camera access as needed, and wait for the host to admit them. Guests can join without creating an account. |
| Call experience | Improved host joining, guest audio and video connection recovery, and responsive room layouts for phones and larger screens. |
| Public website | Improved mobile and tablet navigation, login and signup layouts, and a scrollable app screenshot gallery. Startup changes reduce blocking work during first paint and session restoration. |

[Verified GitHub Actions run for the application branch](https://github.com/Amiteshyadav3333/CHIETCHAT/actions/runs/47535776077)

## ✨ Highlights

| Area | What you get |
| --- | --- |
| 🔐 **Messaging** | End-to-end encrypted DMs and groups, edit/delete/reply/pin/star, reactions, polls, scheduled messages, disappearing (Snap) mode |
| 📞 **Calls** | Voice and video calls over WebRTC, screen sharing, call history and recording |
| 📱 **Social** | Feed with posts, likes, comments, reposts, channels, follow system, rich profiles |
| 🎬 **Reels** | Short videos with iTunes music, filters, captions, categories, view counts |
| 📖 **Stories** | 24-hour photo/video stories with music and privacy controls |
| 🤖 **Saskat AI** | AI companion with interview practice, grammar correction, camera vision, web search, image generation, text-to-speech, 11 languages |
| 💳 **Payments** | Razorpay checkout, Premium plans, referrals, creator monetization, and UPI AutoPay where configured |
| 🛍️ **Local shopping** | Shop listings, storefronts, guest orders, and online checkout where available |
| 🎮 **Fun** | Board games, Snake, in-chat games, virtual gifts |
| 🎨 **Creative tools** | Drawing studio, pro camera, avatar creator, photo stickers |
| 🎙️ **PodLive** | Live podcast streaming with audience interaction |
| 🛡️ **Admin** | Dashboard, content moderation, reports, ad management, analytics |

See [`FEATURES_LIST.md`](./FEATURES_LIST.md) for the broader feature reference.

---

## 🧰 Tech Stack

**Backend**
- Python 3.11 with Flask, served by Gunicorn
- Socket.IO for real-time messaging
- PostgreSQL (database) and Redis (caching / real-time)
- Web Push (VAPID) notifications
- Sentry for error monitoring

**Frontend**
- React, Vite and Tailwind CSS
- Responsive design with offline message queue support

**Integrations**
- **AI:** Google Gemini (primary), Groq / OpenAI / Grok (fallbacks), Serper (web search)
- **Media:** Cloudinary
- **Auth:** Flask account sessions with Supabase-backed Google sign-in and email verification
- **Payments:** Razorpay
- **Calls:** WebRTC with TURN server
- **Music / GIFs / TTS:** iTunes API, Tenor/Giphy, Google Translate TTS

**Deployment**
- Backend on [Render](https://render.com) (`render.yaml`), frontend on [Vercel](https://vercel.com)
- Scheduled jobs on Render cron: scheduled message delivery and data-retention cleanup

---

## 📁 Project Structure

```
CHIETCHAT/
├── .github/workflows/    # CI workflows
├── docs/                 # Project documentation
├── podlive/              # Live podcast module
├── signal-clone/         # Main application
│   ├── backend/          # Flask API, migrations, scheduled scripts
│   ├── frontend/         # React app and Vercel configuration
│   └── services/         # Feature service implementations
├── FEATURES_LIST.md      # Full feature list
├── Procfile              # Process definition
├── render.yaml           # Render deployment blueprint
├── runtime.txt           # Python runtime version
└── test_gemini.py        # Gemini API test script
```

---

## 🚀 Getting Started

### Prerequisites
- Python 3.11+
- Node.js 24+ and npm
- SQLite for local development, PostgreSQL for production
- Redis when using distributed real-time features

### 1. Clone the repository

```bash
git clone https://github.com/Amiteshyadav3333/CHIETCHAT.git
cd CHIETCHAT/signal-clone
```

### 2. Backend setup

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
python -m pip install -r requirements.txt
cp .env.example .env

# Set distinct secret keys and the local URLs shown below first.
python migrate.py
python app.py
```

### 3. Frontend setup

```bash
cd signal-clone/frontend         # from the repository root, in a separate terminal
npm ci
npm run dev
```

Open `http://127.0.0.1:3000`. Vite proxies API, Socket.IO, and upload requests to `http://127.0.0.1:5001` by default. Set `VITE_API_TARGET` in your shell before starting Vite if the backend uses another address.

---

## 🔑 Environment Variables

Create a `.env` file in `signal-clone/backend/`:

```env
# Core
SECRET_KEY=your-secret-key
JWT_SECRET_KEY=your-jwt-secret
DATABASE_URL=sqlite:///db.sqlite
REDIS_URL=redis://localhost:6379
FRONTEND_URL=http://127.0.0.1:3000
BACKEND_URL=http://127.0.0.1:5001
APP_ENV=development

# Auth
SUPABASE_URL=
SUPABASE_ANON_KEY=

# Media
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
MAX_UPLOAD_BYTES=104857600

# Payments
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=

# Push notifications
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=

# Calls (WebRTC)
TURN_URLS=
TURN_SECRET=

# AI
GEMINI_API_KEY=
GROQ_API_KEY=
OPENAI_API_KEY=
SERPER_API_KEY=

# Monitoring & data retention
SENTRY_DSN=
PAYMENT_RETENTION_DAYS=2555
CALL_RECORD_RETENTION_DAYS=90
AI_MEMORY_RETENTION_DAYS=30
AI_MEMORY_MAX_ROWS=100
```

See the [backend environment template](signal-clone/backend/.env.example) for provider settings. Keep local environment files and credentials out of Git.

---

## ☁️ Deployment

The repo includes a Render blueprint (`render.yaml`) that provisions:

| Service | Type | Purpose |
| --- | --- | --- |
| `chietchat` | Web | Main Flask API served by Gunicorn, with readiness at `/health/ready` |
| `chietchat-translation`, `chietchat-music`, `chietchat-social-feed`, `chietchat-ai-generation` | Web | Separate feature services configured in the Render blueprint |
| `chietchat-scheduled-delivery` | Cron (every minute) | Delivers scheduled messages |
| `chietchat-retention-cleanup` | Cron (every 10 minutes) | Cleans up expired data per retention policy |

Set all secret environment variables in the Render dashboard, then deploy. The frontend can be deployed to Vercel by pointing it to `signal-clone/frontend`.

---

## Tests and CI

| Directory | Local verification |
| --- | --- |
| `signal-clone/frontend` | `npm ci`, `npm audit --omit=dev --audit-level=high`, `npm test`, `npm run lint`, `npm run build` |
| `signal-clone/backend` | `python -m pip install -r requirements-dev.txt`, `python -m pip_audit -r requirements.txt`, `python -m pytest tests -q` |
| `podlive/podlive-backend` | `npm ci`, `npm test`, `npm run build` |

[GitHub Actions workflow](.github/workflows/quality.yml)

## 🔒 Privacy & Security

- End-to-end encryption using public/private keys
- Two-factor authentication and recovery codes
- Granular privacy controls: last seen, online status, read receipts, profile photo, stories
- Session and multi-device management
- Automatic data retention and cleanup

---

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/your-feature`
3. Commit your changes: `git commit -m "Add your feature"`
4. Push the branch: `git push origin feature/your-feature`
5. Open a Pull Request

---

## 👨‍💻 Author

**Amitesh Yadav** — [@Amiteshyadav3333](https://github.com/Amiteshyadav3333)

---

⭐ If you like this project, give it a star on GitHub!
