"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const http_1 = __importDefault(require("http"));
const https_1 = __importDefault(require("https"));
const selfsigned_1 = __importDefault(require("selfsigned"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const ws_1 = require("ws");
const multer_1 = __importDefault(require("multer"));
const node_media_server_1 = __importDefault(require("node-media-server"));
const dotenv_1 = __importDefault(require("dotenv"));
// Load environment variables before any service loads
dotenv_1.default.config();
const db_1 = __importDefault(require("./services/db"));
const auth_controller_1 = require("./controllers/auth.controller");
const rateLimit_middleware_1 = require("./middlewares/rateLimit.middleware");
const payment_controller_1 = require("./controllers/payment.controller");
const admin_controller_1 = require("./controllers/admin.controller");
const admin_middleware_1 = require("./middlewares/admin.middleware");
const stream_controller_1 = require("./controllers/stream.controller");
const auth_middleware_1 = require("./middlewares/auth.middleware");
const ffmpeg_manager_1 = require("./services/ffmpeg.manager");
async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal
        });
        clearTimeout(id);
        return response;
    }
    catch (error) {
        clearTimeout(id);
        throw error;
    }
}
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'ag_streaming_super_secret_jwt_key_2026_prod';
let currentTunnelUrl = '';
// Storage configuration for Multer (thumbnails)
const storage = multer_1.default.diskStorage({
    destination: (req, file, cb) => {
        const uploadPath = path_1.default.join(__dirname, '../uploads');
        if (!fs_1.default.existsSync(uploadPath)) {
            fs_1.default.mkdirSync(uploadPath, { recursive: true });
        }
        cb(null, uploadPath);
    },
    filename: (req, file, cb) => {
        cb(null, `thumb_user_${Date.now()}${path_1.default.extname(file.originalname)}`);
    }
});
const upload = (0, multer_1.default)({ storage });
// Standard Middlewares
app.use((0, cors_1.default)());
// Stripe Webhook needs raw body, but since this is mock we use JSON.
// Support standard JSON and URL encoded forms (crucial for Nginx on_publish webhook)
app.use(express_1.default.json({ limit: '20mb' }));
app.use(express_1.default.urlencoded({ extended: true, limit: '20mb' }));
app.use((req, res, next) => {
    console.log(`[HTTP] ${req.method} ${req.url} - body:`, JSON.stringify(req.body));
    const oldJson = res.json;
    res.json = function (body) {
        console.log(`[HTTP] ${req.method} ${req.url} - Response Status: ${res.statusCode} - body:`, JSON.stringify(body));
        return oldJson.call(this, body);
    };
    next();
});
// Static Assets
app.use('/uploads', express_1.default.static(path_1.default.join(__dirname, '../uploads')));
app.use('/admin', express_1.default.static(path_1.default.join(__dirname, '../public/admin')));
// Create HTTP server
const server = http_1.default.createServer(app);
// Initialize WebSocket server
const wss = new ws_1.WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws, req) => {
    console.log('[WebSocket] Connection requested...');
    // URL format: ws://localhost:3000/ws?token=USER_JWT
    const urlParams = new URL(req.url || '', `http://${req.headers.host}`);
    const token = urlParams.searchParams.get('token');
    if (!token) {
        console.log('[WebSocket] Rejected: Missing JWT token');
        ws.close(4001, 'Unauthorized: Token required');
        return;
    }
    jsonwebtoken_1.default.verify(token, JWT_SECRET, (err, decoded) => {
        if (err) {
            console.log('[WebSocket] Rejected: Invalid JWT token');
            ws.close(4003, 'Unauthorized: Invalid token');
            return;
        }
        const user = decoded;
        ffmpeg_manager_1.FFmpegManager.registerSocket(user.id, ws);
    });
});
/**
 * REST API ROUTES
 */
// Health Check
app.get('/api/health', (req, res) => {
    res.json({
        status: 'OK',
        message: 'AG Streaming Backend Relay Server is running.',
        tunnelUrl: currentTunnelUrl
    });
});
// Sync Tunnel URL from Control Panel
app.post('/api/server/tunnel-url', (req, res) => {
    const { tunnelUrl } = req.body;
    currentTunnelUrl = tunnelUrl || '';
    console.log(`[Server] Tunnel URL updated to: ${currentTunnelUrl}`);
    res.json({ success: true, tunnelUrl: currentTunnelUrl });
});
// Authentication with rate limiting
const authLimiter = (0, rateLimit_middleware_1.rateLimiter)({ windowMs: 15 * 60 * 1000, maxAttempts: 15 });
app.post('/api/auth/signup', authLimiter, auth_controller_1.signup);
app.post('/api/auth/login', authLimiter, auth_controller_1.login);
app.get('/api/auth/profile', auth_middleware_1.authenticateToken, auth_controller_1.getProfile);
app.post('/api/auth/social-tokens', auth_middleware_1.authenticateToken, auth_controller_1.updateSocialTokens);
app.post('/api/auth/forgot-password', authLimiter, auth_controller_1.requestPasswordReset);
app.post('/api/auth/reset-password', authLimiter, auth_controller_1.verifyAndResetPassword);
function getRedirectUri(req, platform) {
    // If the control panel registered an active public tunnel URL, use it as the permanent OAuth callback base!
    if (currentTunnelUrl && currentTunnelUrl.trim().length > 0) {
        let base = currentTunnelUrl.trim();
        if (base.endsWith('/api')) {
            base = base.substring(0, base.length - 4);
        }
        if (base.endsWith('/')) {
            base = base.substring(0, base.length - 1);
        }
        return `${base}/api/auth/${platform}/callback`;
    }
    if (platform === 'facebook') {
        if (process.env.REDIRECT_URI_FACEBOOK) {
            return process.env.REDIRECT_URI_FACEBOOK;
        }
        const hostHeader = req.headers.host || 'localhost:3000';
        const parts = hostHeader.split(':');
        const requestHost = parts[0] || 'localhost';
        const isIp = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(requestHost);
        if (isIp) {
            return `https://${requestHost}.sslip.io:3443/api/auth/facebook/callback`;
        }
        else if (requestHost.endsWith('.loca.lt') || requestHost.includes('tunnel') || (!hostHeader.includes(':') && requestHost !== 'localhost')) {
            return `https://${requestHost}/api/auth/facebook/callback`;
        }
        else {
            const port = parts[1] ? `:${parts[1]}` : '';
            return `http://${requestHost}${port}/api/auth/facebook/callback`;
        }
    }
    else {
        // google
        if (process.env.REDIRECT_URI_GOOGLE) {
            return process.env.REDIRECT_URI_GOOGLE;
        }
        const hostHeader = req.headers.host || 'localhost:3000';
        const parts = hostHeader.split(':');
        const requestHost = parts[0] || 'localhost';
        const isIp = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(requestHost);
        if (isIp) {
            // Google requires HTTPS for sslip.io custom domains (it's not localhost)
            return `https://${requestHost}.sslip.io:3443/api/auth/google/callback`;
        }
        else if (requestHost.endsWith('.loca.lt') || requestHost.includes('tunnel') || (!hostHeader.includes(':') && requestHost !== 'localhost')) {
            return `https://${requestHost}/api/auth/google/callback`;
        }
        else {
            const protocol = req.protocol || 'http';
            return `${protocol}://${hostHeader}/api/auth/google/callback`;
        }
    }
}
// OAuth Endpoints (Real API with Mock fallbacks)
app.get('/api/auth/google', (req, res) => {
    const userId = req.query.userId;
    if (!userId) {
        res.status(400).send('Missing userId query parameter');
        return;
    }
    const clientId = process.env.GOOGLE_CLIENT_ID || '';
    const isMock = !clientId || clientId.includes('mock') || clientId.includes('placeholder');
    if (isMock) {
        console.log(`[Google OAuth] Simulating OAuth redirect for User ID: ${userId}`);
        const host = req.headers.host || 'localhost:3000';
        const protocol = req.protocol || 'http';
        const redirectUrl = `${protocol}://${host}/api/auth/google/callback?code=mock_google_code&state=${userId}`;
        res.redirect(redirectUrl);
        return;
    }
    const redirectUri = getRedirectUri(req, 'google');
    const scopes = [
        'https://www.googleapis.com/auth/youtube.force-ssl',
        'https://www.googleapis.com/auth/youtube'
    ].join(' ');
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` + new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: scopes,
        state: String(userId),
        access_type: 'offline',
        prompt: 'consent'
    }).toString();
    res.redirect(authUrl);
});
app.get('/api/auth/google/callback', async (req, res) => {
    const { code, state: userIdStr } = req.query;
    if (!code || !userIdStr) {
        res.status(400).send('Authorization code or state (userId) missing.');
        return;
    }
    const userId = parseInt(userIdStr);
    const clientId = process.env.GOOGLE_CLIENT_ID || '';
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
    const isMock = code === 'mock_google_code' || !clientId || clientId.includes('mock');
    try {
        let accessToken = `mock_google_token_${userId}`;
        let refreshToken = `mock_google_refresh_${userId}`;
        if (!isMock) {
            const redirectUri = getRedirectUri(req, 'google');
            const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: new URLSearchParams({
                    code: code,
                    client_id: clientId,
                    client_secret: clientSecret,
                    redirect_uri: redirectUri,
                    grant_type: 'authorization_code'
                })
            });
            if (!tokenRes.ok) {
                const errorText = await tokenRes.text();
                throw new Error(`Google token exchange failed: ${errorText}`);
            }
            const tokenData = await tokenRes.json();
            accessToken = tokenData.access_token;
            refreshToken = tokenData.refresh_token || null;
        }
        await db_1.default.user.update({
            where: { id: userId },
            data: {
                googleAccessToken: accessToken,
                googleRefreshToken: refreshToken
            }
        });
        await db_1.default.log.create({
            data: {
                userId,
                level: 'INFO',
                message: `Real Google OAuth linked successfully. Token length: ${accessToken.length}`
            }
        });
        res.send(getSuccessHtml('YouTube'));
    }
    catch (error) {
        console.error('[Google Callback Error]:', error);
        res.status(500).send(`Failed to connect your YouTube account: ${error.message}`);
    }
});
app.get('/api/auth/facebook', (req, res) => {
    const userId = req.query.userId;
    if (!userId) {
        res.status(400).send('Missing userId query parameter');
        return;
    }
    const appId = process.env.FACEBOOK_APP_ID || '';
    const isMock = !appId || appId.includes('mock') || appId.includes('placeholder');
    if (isMock) {
        console.log(`[Facebook OAuth] Simulating OAuth redirect for User ID: ${userId}`);
        const host = req.headers.host || 'localhost:3000';
        const protocol = req.protocol || 'http';
        const redirectUrl = `${protocol}://${host}/api/auth/facebook/callback?code=mock_facebook_code&state=${userId}`;
        res.redirect(redirectUrl);
        return;
    }
    const redirectUri = getRedirectUri(req, 'facebook');
    const scopes = ['email', 'public_profile', 'publish_video'].join(',');
    const authUrl = `https://www.facebook.com/v18.0/dialog/oauth?` + new URLSearchParams({
        client_id: appId,
        redirect_uri: redirectUri,
        state: String(userId),
        scope: scopes
    }).toString();
    res.redirect(authUrl);
});
app.get('/api/auth/facebook/callback', async (req, res) => {
    const { code, state: userIdStr } = req.query;
    if (!code || !userIdStr) {
        res.status(400).send('Authorization code or state (userId) missing.');
        return;
    }
    const userId = parseInt(userIdStr);
    const appId = process.env.FACEBOOK_APP_ID || '';
    const appSecret = process.env.FACEBOOK_APP_SECRET || '';
    const isMock = code === 'mock_facebook_code' || !appId || appId.includes('mock');
    try {
        let accessToken = `mock_facebook_token_${userId}`;
        if (!isMock) {
            const redirectUri = getRedirectUri(req, 'facebook');
            const tokenRes = await fetchWithTimeout(`https://graph.facebook.com/v18.0/oauth/access_token?` + new URLSearchParams({
                client_id: appId,
                redirect_uri: redirectUri,
                client_secret: appSecret,
                code: code
            }));
            if (!tokenRes.ok) {
                const errorText = await tokenRes.text();
                throw new Error(`Facebook code exchange failed: ${errorText}`);
            }
            const tokenData = await tokenRes.json();
            const shortLivedToken = tokenData.access_token;
            // Exchange user token for long-lived 60-day token
            const longLivedRes = await fetchWithTimeout(`https://graph.facebook.com/v18.0/oauth/access_token?` + new URLSearchParams({
                grant_type: 'fb_exchange_token',
                client_id: appId,
                client_secret: appSecret,
                fb_exchange_token: shortLivedToken
            }));
            if (!longLivedRes.ok) {
                console.warn('[Facebook OAuth] Long lived token exchange failed, using short lived token.');
                accessToken = shortLivedToken;
            }
            else {
                const longLivedData = await longLivedRes.json();
                accessToken = longLivedData.access_token;
            }
        }
        await db_1.default.user.update({
            where: { id: userId },
            data: {
                facebookAccessToken: accessToken
            }
        });
        await db_1.default.log.create({
            data: {
                userId,
                level: 'INFO',
                message: `Real Facebook OAuth linked successfully. Token length: ${accessToken.length}`
            }
        });
        res.send(getSuccessHtml('Facebook'));
    }
    catch (error) {
        console.error('[Facebook Callback Error]:', error);
        res.status(500).send(`Failed to connect your Facebook account: ${error.message}`);
    }
});
function getSuccessHtml(platform) {
    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Account Connected Successfully - AG Streaming</title>
  <style>
    body {
      background-color: #0F0C24;
      color: #FFFFFF;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      display: flex;
      justify-content: center;
      align-items: center;
      height: 100vh;
      margin: 0;
    }
    .card {
      background: rgba(30, 27, 75, 0.4);
      backdrop-filter: blur(10px);
      border: 1px solid rgba(139, 92, 246, 0.3);
      padding: 40px;
      border-radius: 20px;
      text-align: center;
      max-width: 400px;
      box-shadow: 0 10px 30px rgba(0,0,0,0.5);
    }
    .icon {
      font-size: 64px;
      color: #14B8A6;
      margin-bottom: 20px;
      animation: scaleUp 0.5s ease-out;
    }
    h1 {
      font-size: 24px;
      margin-bottom: 10px;
      background: linear-gradient(135deg, #A5B4FC, #8B5CF6);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    p {
      color: #A5B4FC;
      font-size: 14px;
      line-height: 1.6;
    }
    @keyframes scaleUp {
      0% { transform: scale(0); }
      100% { transform: scale(1); }
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">✓</div>
    <h1>${platform} Connected!</h1>
    <p>Your ${platform} account has been successfully linked to AG Streaming. You can now close this tab and return to the application to start broadcasting.</p>
  </div>
</body>
</html>
  `;
}
// Payments (Billing)
app.post('/api/payments/webhook', payment_controller_1.handleStripeWebhook);
app.post('/api/payments/mock-success', payment_controller_1.mockCheckoutSuccess); // Dev-friendly route for subscription mock
// Admin Routes
app.post('/api/admin/login', admin_controller_1.adminLogin);
app.get('/api/admin/users', admin_middleware_1.authenticateAdmin, admin_controller_1.listUsers);
app.post('/api/admin/users/:id/premium', admin_middleware_1.authenticateAdmin, admin_controller_1.updatePremiumDuration);
// Stream Management (Protected)
app.patch('/api/streams/metadata', auth_middleware_1.authenticateToken, stream_controller_1.updateStreamMetadata);
app.post('/api/streams/thumbnail', auth_middleware_1.authenticateToken, upload.single('thumbnail'), stream_controller_1.uploadThumbnail);
app.post('/api/streams/go-live', auth_middleware_1.authenticateToken, stream_controller_1.goLiveHandshake);
app.post('/api/streams/stop', auth_middleware_1.authenticateToken, stream_controller_1.stopLiveStream);
// Webhook for external RTMP Servers (e.g., Nginx-RTMP on_publish hook)
app.post('/api/streams/validate', stream_controller_1.validateStream);
/**
 * NODE-MEDIA-SERVER: SELF-CONTAINED INTERNAL RTMP INGEST
 */
const nmsConfig = {
    rtmp: {
        port: 1935,
        chunk_size: 4000,
        gop_cache: false,
        ping: 10,
        ping_timeout: 30
    },
    http: {
        port: 8000,
        allow_origin: '*'
    }
};
const nms = new node_media_server_1.default(nmsConfig);
// Handle stream connection events in NodeMediaServer to apply the subscription checks.
nms.on('prePublish', async (id, StreamPath, args) => {
    console.log(`[RTMP-Server] Ingest connection request: ${StreamPath} args:`, args);
    // Expect StreamPath format: /live/USER_ID
    const match = StreamPath.match(/\/live\/(\d+)/);
    if (!match) {
        console.warn(`[RTMP-Server] Ingest rejected: Invalid stream path format '${StreamPath}'`);
        const session = nms.getSession(id);
        if (session)
            session.reject();
        return;
    }
    const userId = parseInt(match[1]);
    const token = args.token;
    if (!token) {
        console.warn(`[RTMP-Server] Ingest rejected: Missing validation token for User ${userId}`);
        const session = nms.getSession(id);
        if (session)
            session.reject();
        return;
    }
    try {
        const user = await db_1.default.user.findUnique({
            where: { id: userId },
            include: { streamState: true }
        });
        if (!user || !user.streamState) {
            console.warn(`[RTMP-Server] Ingest rejected: User ${userId} not found.`);
            const session = nms.getSession(id);
            if (session)
                session.reject();
            return;
        }
        // Token authentication validation
        if (user.streamState.streamToken !== token) {
            console.warn(`[RTMP-Server] Ingest rejected: Token mismatch for User ${userId}`);
            const session = nms.getSession(id);
            if (session)
                session.reject();
            return;
        }
        console.log(`[RTMP-Server] Connection authorized for User ID: ${userId}`);
    }
    catch (error) {
        console.error('[RTMP-Server] Validation exception:', error);
        const session = nms.getSession(id);
        if (session)
            session.reject();
    }
});
// Relaying actions on publishing event trigger
nms.on('postPublish', async (id, StreamPath, args) => {
    const match = StreamPath.match(/\/live\/(\d+)/);
    if (!match)
        return;
    const userId = parseInt(match[1]);
    console.log(`[RTMP-Server] User ${userId} started streaming. Initiating FFmpeg relay...`);
    try {
        const user = await db_1.default.user.findUnique({
            where: { id: userId },
            include: { streamState: true }
        });
        if (user && user.streamState && user.streamState.isActive) {
            // Local source path (incoming stream to node-media-server)
            const localIngestSource = `rtmp://127.0.0.1:1935/live/${userId}`;
            // Start zero-transcode duplicate stream relay to YouTube + Facebook
            ffmpeg_manager_1.FFmpegManager.startRelay(userId, localIngestSource, {
                youtube: user.streamState.youtubeIngestUrl || '',
                facebook: user.streamState.facebookIngestUrl || ''
            });
        }
    }
    catch (error) {
        console.error('[RTMP-Server] Error setting up FFmpeg relay in postPublish:', error);
    }
});
// Relaying termination on disconnect
nms.on('donePublish', (id, StreamPath, args) => {
    const match = StreamPath.match(/\/live\/(\d+)/);
    if (!match)
        return;
    const userId = parseInt(match[1]);
    console.log(`[RTMP-Server] User ${userId} disconnected. Terminating FFmpeg relay...`);
    ffmpeg_manager_1.FFmpegManager.stopRelay(userId);
    // Update DB state
    db_1.default.streamState.update({
        where: { userId },
        data: {
            isActive: false,
            streamToken: null,
            startedAt: null
        }
    }).catch(console.error);
});
// Start servers
server.listen(PORT, () => {
    console.log(`================================================================`);
    console.log(` AG STREAMING BACKEND RELAY SERVER RUNNING ON PORT ${PORT}`);
    console.log(` WebSocket Connection: ws://localhost:${PORT}/ws`);
    console.log(`================================================================`);
    // Start the internal RTMP server
    nms.run();
});
// Start HTTPS server on port 3443 for Secure OAuth callbacks
const startHttpsServer = async () => {
    try {
        const attrs = [{ name: 'commonName', value: '192.168.10.103.sslip.io' }];
        const pems = await selfsigned_1.default.generate(attrs, { days: 365 });
        const httpsServer = https_1.default.createServer({
            key: pems.private,
            cert: pems.cert
        }, app);
        const HTTPS_PORT = 3443;
        httpsServer.listen(HTTPS_PORT, () => {
            console.log(`================================================================`);
            console.log(` SECURE HTTPS SERVER RUNNING ON PORT ${HTTPS_PORT} FOR OAUTH CALLBACKS`);
            console.log(`================================================================`);
        });
    }
    catch (sslErr) {
        console.error('[HTTPS Server] Failed to start secure server:', sslErr.message);
    }
};
startHttpsServer();
//# sourceMappingURL=server.js.map