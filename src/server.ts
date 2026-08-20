import express from 'express';
import cors from 'cors';
import http from 'http';
import https from 'https';
import selfsigned from 'selfsigned';
import path from 'path';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import { WebSocketServer, WebSocket } from 'ws';
import multer from 'multer';
import NodeMediaServer from 'node-media-server';
import dotenv from 'dotenv';

// Load environment variables before any service loads
dotenv.config();

import prisma from './services/db';
import { signup, login, getProfile, updateSocialTokens, requestPasswordReset, verifyAndResetPassword } from './controllers/auth.controller';
import { rateLimiter } from './middlewares/rateLimit.middleware';
import { handleStripeWebhook, mockCheckoutSuccess } from './controllers/payment.controller';
import { adminLogin, listUsers, updatePremiumDuration } from './controllers/admin.controller';
import { authenticateAdmin } from './middlewares/admin.middleware';
import {
  updateStreamMetadata,
  uploadThumbnail,
  goLiveHandshake,
  stopLiveStream,
  validateStream
} from './controllers/stream.controller';
import { authenticateToken } from './middlewares/auth.middleware';
import { checkPremiumSubscription } from './middlewares/subscription.middleware';
import { FFmpegManager } from './services/ffmpeg.manager';

async function fetchWithTimeout(url: string, options: any = {}, timeoutMs = 12000): Promise<any> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(id);
    return response;
  } catch (error) {
    clearTimeout(id);
    throw error;
  }
}

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'ag_streaming_super_secret_jwt_key_2026_prod';
let currentTunnelUrl = '';

// Storage configuration for Multer (thumbnails)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(__dirname, '../uploads');
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: (req, file, cb) => {
    cb(null, `thumb_user_${Date.now()}${path.extname(file.originalname)}`);
  }
});
const upload = multer({ storage });

// Standard Middlewares
app.use(cors());
// Stripe Webhook needs raw body, but since this is mock we use JSON.
// Support standard JSON and URL encoded forms (crucial for Nginx on_publish webhook)
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

app.use((req, res, next) => {
  console.log(`[HTTP] ${req.method} ${req.url} - body:`, JSON.stringify(req.body));
  const oldJson = res.json;
  res.json = function(body) {
    console.log(`[HTTP] ${req.method} ${req.url} - Response Status: ${res.statusCode} - body:`, JSON.stringify(body));
    return oldJson.call(this, body);
  };
  next();
});

// Static Assets
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));
app.use('/admin', express.static(path.join(__dirname, '../public/admin')));

// Create HTTP server
const server = http.createServer(app);

// Initialize WebSocket server
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws: WebSocket, req) => {
  console.log('[WebSocket] Connection requested...');
  
  // URL format: ws://localhost:3000/ws?token=USER_JWT
  const urlParams = new URL(req.url || '', `http://${req.headers.host}`);
  const token = urlParams.searchParams.get('token');

  if (!token) {
    console.log('[WebSocket] Rejected: Missing JWT token');
    ws.close(4001, 'Unauthorized: Token required');
    return;
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      console.log('[WebSocket] Rejected: Invalid JWT token');
      ws.close(4003, 'Unauthorized: Invalid token');
      return;
    }

    const user = decoded as { id: number; email: string };
    FFmpegManager.registerSocket(user.id, ws);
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
const authLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 15 });

app.post('/api/auth/signup', authLimiter, signup);
app.post('/api/auth/login', authLimiter, login);
app.get('/api/auth/profile', authenticateToken, getProfile);
app.post('/api/auth/social-tokens', authenticateToken, updateSocialTokens);
app.post('/api/auth/forgot-password', authLimiter, requestPasswordReset);
app.post('/api/auth/reset-password', authLimiter, verifyAndResetPassword);

function getRedirectUri(req: express.Request, platform: 'google' | 'facebook'): string {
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
    } else if (requestHost.endsWith('.loca.lt') || requestHost.includes('tunnel') || (!hostHeader.includes(':') && requestHost !== 'localhost')) {
      return `https://${requestHost}/api/auth/facebook/callback`;
    } else {
      const port = parts[1] ? `:${parts[1]}` : '';
      return `http://${requestHost}${port}/api/auth/facebook/callback`;
    }
  } else {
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
    } else if (requestHost.endsWith('.loca.lt') || requestHost.includes('tunnel') || (!hostHeader.includes(':') && requestHost !== 'localhost')) {
      return `https://${requestHost}/api/auth/google/callback`;
    } else {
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

  const userId = parseInt(userIdStr as string);
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  const isMock = code === 'mock_google_code' || !clientId || clientId.includes('mock');

  try {
    let accessToken = `mock_google_token_${userId}`;
    let refreshToken: string | null = `mock_google_refresh_${userId}`;

    if (!isMock) {
      const redirectUri = getRedirectUri(req, 'google');

      const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          code: code as string,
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

      const tokenData = await tokenRes.json() as any;
      accessToken = tokenData.access_token;
      refreshToken = tokenData.refresh_token || null;
    }

    await prisma.user.update({
      where: { id: userId },
      data: {
        googleAccessToken: accessToken,
        googleRefreshToken: refreshToken
      }
    });

    await prisma.log.create({
      data: {
        userId,
        level: 'INFO',
        message: `Real Google OAuth linked successfully. Token length: ${accessToken.length}`
      }
    });

    res.send(getSuccessHtml('YouTube'));
  } catch (error: any) {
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

  const userId = parseInt(userIdStr as string);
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
        code: code as string
      }));

      if (!tokenRes.ok) {
        const errorText = await tokenRes.text();
        throw new Error(`Facebook code exchange failed: ${errorText}`);
      }

      const tokenData = await tokenRes.json() as any;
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
      } else {
        const longLivedData = await longLivedRes.json() as any;
        accessToken = longLivedData.access_token;
      }
    }

    await prisma.user.update({
      where: { id: userId },
      data: {
        facebookAccessToken: accessToken
      }
    });

    await prisma.log.create({
      data: {
        userId,
        level: 'INFO',
        message: `Real Facebook OAuth linked successfully. Token length: ${accessToken.length}`
      }
    });

    res.send(getSuccessHtml('Facebook'));
  } catch (error: any) {
    console.error('[Facebook Callback Error]:', error);
    res.status(500).send(`Failed to connect your Facebook account: ${error.message}`);
  }
});

function getSuccessHtml(platform: string): string {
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
app.post('/api/payments/webhook', handleStripeWebhook);
app.post('/api/payments/mock-success', mockCheckoutSuccess); // Dev-friendly route for subscription mock

// Admin Routes
app.post('/api/admin/login', adminLogin);
app.get('/api/admin/users', authenticateAdmin as any, listUsers);
app.post('/api/admin/users/:id/premium', authenticateAdmin as any, updatePremiumDuration);

// Stream Management (Protected)
app.patch(
  '/api/streams/metadata',
  authenticateToken,
  updateStreamMetadata
);
app.post(
  '/api/streams/thumbnail',
  authenticateToken,
  upload.single('thumbnail'),
  uploadThumbnail
);
app.post(
  '/api/streams/go-live',
  authenticateToken,
  goLiveHandshake
);
app.post(
  '/api/streams/stop',
  authenticateToken,
  stopLiveStream
);

// Webhook for external RTMP Servers (e.g., Nginx-RTMP on_publish hook)
app.post('/api/streams/validate', validateStream);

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

const nms = new NodeMediaServer(nmsConfig);

// Handle stream connection events in NodeMediaServer to apply the subscription checks.
nms.on('prePublish', async (id: string, StreamPath: string, args: any) => {
  console.log(`[RTMP-Server] Ingest connection request: ${StreamPath} args:`, args);

  // Expect StreamPath format: /live/USER_ID
  const match = StreamPath.match(/\/live\/(\d+)/);
  if (!match) {
    console.warn(`[RTMP-Server] Ingest rejected: Invalid stream path format '${StreamPath}'`);
    const session = nms.getSession(id);
    if (session) session.reject();
    return;
  }

  const userId = parseInt(match[1]);
  const token = args.token;

  if (!token) {
    console.warn(`[RTMP-Server] Ingest rejected: Missing validation token for User ${userId}`);
    const session = nms.getSession(id);
    if (session) session.reject();
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { streamState: true }
    });

    if (!user || !user.streamState) {
      console.warn(`[RTMP-Server] Ingest rejected: User ${userId} not found.`);
      const session = nms.getSession(id);
      if (session) session.reject();
      return;
    }



    // Token authentication validation
    if (user.streamState.streamToken !== token) {
      console.warn(`[RTMP-Server] Ingest rejected: Token mismatch for User ${userId}`);
      const session = nms.getSession(id);
      if (session) session.reject();
      return;
    }

    console.log(`[RTMP-Server] Connection authorized for User ID: ${userId}`);
  } catch (error) {
    console.error('[RTMP-Server] Validation exception:', error);
    const session = nms.getSession(id);
    if (session) session.reject();
  }
});

// Relaying actions on publishing event trigger
nms.on('postPublish', async (id: string, StreamPath: string, args: any) => {
  const match = StreamPath.match(/\/live\/(\d+)/);
  if (!match) return;

  const userId = parseInt(match[1]);
  console.log(`[RTMP-Server] User ${userId} started streaming. Initiating FFmpeg relay...`);

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { streamState: true }
    });

    if (user && user.streamState && user.streamState.isActive) {
      // Local source path (incoming stream to node-media-server)
      const localIngestSource = `rtmp://127.0.0.1:1935/live/${userId}`;
      
      // Start zero-transcode duplicate stream relay to YouTube + Facebook
      FFmpegManager.startRelay(userId, localIngestSource, {
        youtube: user.streamState.youtubeIngestUrl || '',
        facebook: user.streamState.facebookIngestUrl || ''
      });
    }
  } catch (error) {
    console.error('[RTMP-Server] Error setting up FFmpeg relay in postPublish:', error);
  }
});

// Relaying termination on disconnect
nms.on('donePublish', (id: string, StreamPath: string, args: any) => {
  const match = StreamPath.match(/\/live\/(\d+)/);
  if (!match) return;

  const userId = parseInt(match[1]);
  console.log(`[RTMP-Server] User ${userId} disconnected. Terminating FFmpeg relay...`);
  
  FFmpegManager.stopRelay(userId);

  // Update DB state
  prisma.streamState.update({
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
    const pems = await selfsigned.generate(attrs, { days: 365 } as any);
    
    const httpsServer = https.createServer({
      key: pems.private,
      cert: pems.cert
    }, app);
    
    const HTTPS_PORT = 3443;
    httpsServer.listen(HTTPS_PORT, () => {
      console.log(`================================================================`);
      console.log(` SECURE HTTPS SERVER RUNNING ON PORT ${HTTPS_PORT} FOR OAUTH CALLBACKS`);
      console.log(`================================================================`);
    });
  } catch (sslErr: any) {
    console.error('[HTTPS Server] Failed to start secure server:', sslErr.message);
  }
};

startHttpsServer();
