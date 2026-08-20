"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlatformService = void 0;
const db_1 = __importDefault(require("./db"));
async function fetchWithTimeout(url, init = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            ...init,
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
class PlatformService {
    /**
     * Refreshes the Google OAuth access token using the stored refresh token
     */
    static async refreshGoogleToken(userId) {
        console.log(`[YouTube API] Attempting to refresh access token for User ${userId}`);
        const user = await db_1.default.user.findUnique({
            where: { id: userId }
        });
        if (!user || !user.googleRefreshToken) {
            throw new Error('No Google refresh token available in database.');
        }
        const response = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: new URLSearchParams({
                client_id: process.env.GOOGLE_CLIENT_ID || '',
                client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
                refresh_token: user.googleRefreshToken,
                grant_type: 'refresh_token'
            })
        });
        if (!response.ok) {
            throw new Error(`Google OAuth token refresh request failed: ${await response.text()}`);
        }
        const data = await response.json();
        const newAccessToken = data.access_token;
        await db_1.default.user.update({
            where: { id: userId },
            data: { googleAccessToken: newAccessToken }
        });
        console.log(`[YouTube API] Google token refreshed successfully for User ${userId}`);
        return newAccessToken;
    }
    /**
     * YouTube Live API Insertion (liveBroadcasts, liveStreams, bind)
     */
    static async setupYouTubeLive(userId, accessToken, title, description) {
        let currentToken = accessToken;
        let attempts = 0;
        while (attempts < 2) {
            attempts++;
            try {
                console.log(`[YouTube API] Initializing broadcast creation... Token length: ${currentToken.length}, attempt: ${attempts}`);
                // If it looks like a manual Stream Key (does not start with Google OAuth prefix "ya29." and is not mock),
                // we bypass the API call and return the ingestion URL with the stream key directly!
                if (!currentToken.startsWith('ya29.') && !currentToken.startsWith('mock_')) {
                    console.log(`[YouTube] Using direct Stream Key: ${currentToken}`);
                    return {
                        broadcastId: 'manual-yt-broadcast',
                        streamId: 'manual-yt-stream',
                        ingestUrl: `rtmps://a.rtmp.youtube.com/live2/${currentToken}`
                    };
                }
                const isMockToken = currentToken.startsWith('mock_');
                if (isMockToken) {
                    const mockBroadcastId = `yt-broad-${Math.random().toString(36).substr(2, 9)}`;
                    const mockStreamId = `yt-stream-${Math.random().toString(36).substr(2, 9)}`;
                    const mockStreamKey = `live_yt_${Math.random().toString(36).substr(2, 12)}`;
                    const mockIngestUrl = `rtmps://a.rtmp.youtube.com/live2/${mockStreamKey}`;
                    return {
                        broadcastId: mockBroadcastId,
                        streamId: mockStreamId,
                        ingestUrl: mockIngestUrl
                    };
                }
                // API invocation representation with timeout
                const broadcastRes = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet,status,contentDetails', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${currentToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        snippet: {
                            title,
                            description,
                            scheduledStartTime: new Date().toISOString()
                        },
                        status: {
                            privacyStatus: 'public', // Set to public so live is visible directly to audience
                            selfDeclaredCreativeCommons: false
                        },
                        contentDetails: {
                            enableAutoStart: true,
                            enableAutoStop: true,
                            monitorStream: {
                                enableMonitorStream: false // Bypasses YouTube monitor/preview screen to go live directly
                            }
                        }
                    }),
                }, 15000);
                if (broadcastRes.status === 401 && attempts === 1) {
                    console.log('[YouTube API] Received 401 Unauthorized. Attempting to refresh Google token...');
                    try {
                        currentToken = await PlatformService.refreshGoogleToken(userId);
                        continue; // Retry standard request with refreshed token
                    }
                    catch (refreshErr) {
                        console.error('[YouTube API Token Refresh Error]:', refreshErr.message);
                        throw new Error(`Authentication token expired and refresh failed: ${refreshErr.message}`);
                    }
                }
                if (!broadcastRes.ok) {
                    const errText = await broadcastRes.text();
                    let msg = errText;
                    try {
                        const parsed = JSON.parse(errText);
                        if (parsed.error && parsed.error.message) {
                            msg = parsed.error.message;
                        }
                    }
                    catch (e) { }
                    throw new Error(`YouTube Broadcast setup failed: ${msg}`);
                }
                const broadcastData = await broadcastRes.json();
                const broadcastId = broadcastData.id;
                // Create stream
                const streamRes = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/liveStreams?part=snippet,cdn', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${currentToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        snippet: { title: `${title} - Ingest Stream` },
                        cdn: {
                            frameRate: '30fps',
                            resolution: '1080p',
                            ingestionType: 'rtmp'
                        }
                    }),
                }, 15000);
                if (!streamRes.ok) {
                    const errText = await streamRes.text();
                    let msg = errText;
                    try {
                        const parsed = JSON.parse(errText);
                        if (parsed.error && parsed.error.message) {
                            msg = parsed.error.message;
                        }
                    }
                    catch (e) { }
                    throw new Error(`YouTube LiveStream setup failed: ${msg}`);
                }
                const streamData = await streamRes.json();
                const streamId = streamData.id;
                const ingestAddress = streamData.cdn.ingestionInfo.rtmpsIngestionAddress;
                const streamKey = streamData.cdn.ingestionInfo.streamName;
                const ingestUrl = `${ingestAddress}/${streamKey}`;
                // Bind Broadcast and Stream
                const bindRes = await fetchWithTimeout(`https://www.googleapis.com/youtube/v3/liveBroadcasts/bind?id=${broadcastId}&part=id&streamId=${streamId}`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${currentToken}`
                    }
                }, 15000);
                if (!bindRes.ok) {
                    const errText = await bindRes.text();
                    let msg = errText;
                    try {
                        const parsed = JSON.parse(errText);
                        if (parsed.error && parsed.error.message) {
                            msg = parsed.error.message;
                        }
                    }
                    catch (e) { }
                    throw new Error(`YouTube LiveBroadcast Bind failed: ${msg}`);
                }
                return { broadcastId, streamId, ingestUrl };
            }
            catch (error) {
                console.error('[YouTube API Error]:', error.message);
                if (attempts >= 2) {
                    throw error;
                }
            }
        }
        throw new Error('Failed to setup YouTube live broadcast after refresh attempt.');
    }
    /**
     * Facebook Live Graph API Integration (/me/live_videos)
     */
    static async setupFacebookLive(accessToken, title, description) {
        try {
            console.log(`[Facebook Graph API] Creating live video... Token length: ${accessToken.length}`);
            // If it looks like a manual Stream Key (relatively short, i.e., < 60 chars),
            // we bypass the API call and return the ingestion URL with the stream key directly!
            if (!accessToken.startsWith('mock_') && accessToken.length < 60) {
                console.log(`[Facebook] Using direct Stream Key: ${accessToken}`);
                return {
                    videoId: 'manual-fb-video',
                    ingestUrl: `rtmps://live-api-s.facebook.com:443/rtmp/${accessToken}`
                };
            }
            const isMockToken = accessToken.startsWith('mock_');
            if (isMockToken) {
                const mockVideoId = `fb-video-${Math.random().toString(36).substr(2, 9)}`;
                const mockStreamKey = `live_fb_${Math.random().toString(36).substr(2, 12)}`;
                const mockIngestUrl = `rtmps://live-api-s.facebook.com:443/rtmp/${mockStreamKey}`;
                return {
                    videoId: mockVideoId,
                    ingestUrl: mockIngestUrl
                };
            }
            // Graph API Call - Using URLSearchParams (application/x-www-form-urlencoded) is standard for Facebook Graph API
            const params = new URLSearchParams({
                title,
                description,
                status: 'LIVE_NOW',
                'privacy': JSON.stringify({ value: 'EVERYONE' }),
                access_token: accessToken
            });
            const res = await fetchWithTimeout(`https://graph.facebook.com/v18.0/me/live_videos`, {
                method: 'POST',
                body: params
            }, 15000);
            if (!res.ok) {
                const errText = await res.text();
                let msg = errText;
                try {
                    const parsed = JSON.parse(errText);
                    if (parsed.error && parsed.error.message) {
                        msg = parsed.error.message;
                    }
                }
                catch (e) { }
                throw new Error(`Facebook API Error: ${msg}`);
            }
            const fbData = await res.json();
            const videoId = fbData.id;
            const ingestUrl = fbData.secure_stream_url || fbData.stream_url;
            return { videoId, ingestUrl };
        }
        catch (error) {
            console.error('[Facebook API Error]:', error.message);
            throw error;
        }
    }
    /**
     * Transition YouTube Broadcast status to 'complete' to end the stream
     */
    static async stopYouTubeLive(userId, accessToken, broadcastId) {
        let currentToken = accessToken;
        let attempts = 0;
        while (attempts < 2) {
            attempts++;
            try {
                console.log(`[YouTube API] Transitioning broadcast ${broadcastId} to complete...`);
                if (!currentToken.startsWith('ya29.') && !currentToken.startsWith('mock_')) {
                    console.log(`[YouTube] Skipping transition for manual stream key`);
                    return;
                }
                const isMockToken = currentToken.startsWith('mock_');
                if (isMockToken) {
                    console.log(`[YouTube API] Simulated broadcast transition to complete.`);
                    return;
                }
                const res = await fetch(`https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?broadcastStatus=complete&id=${broadcastId}&part=id,status`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${currentToken}`
                    }
                });
                if (res.status === 401 && attempts === 1) {
                    console.log('[YouTube API] 401 on transition. Refreshing Google token...');
                    try {
                        currentToken = await PlatformService.refreshGoogleToken(userId);
                        continue;
                    }
                    catch (refreshErr) {
                        console.error('[YouTube API Token Refresh Error on stop]:', refreshErr);
                        throw refreshErr;
                    }
                }
                if (!res.ok) {
                    const errText = await res.text();
                    console.error(`[YouTube API] LiveBroadcast transition to complete failed: ${errText}`);
                    await db_1.default.log.create({
                        data: {
                            userId,
                            level: 'ERROR',
                            message: `YouTube LiveBroadcast transition to complete failed: ${errText.substring(0, 1000)}`
                        }
                    }).catch(console.error);
                }
                else {
                    console.log(`[YouTube API] Broadcast ${broadcastId} transitioned to complete.`);
                    await db_1.default.log.create({
                        data: {
                            userId,
                            level: 'INFO',
                            message: `YouTube Broadcast ${broadcastId} successfully transitioned to complete.`
                        }
                    }).catch(console.error);
                }
                return;
            }
            catch (error) {
                console.error('[YouTube API Stop Error]:', error.message);
                await db_1.default.log.create({
                    data: {
                        userId,
                        level: 'ERROR',
                        message: `YouTube API Stop Exception: ${error.message}`
                    }
                }).catch(console.error);
                if (attempts >= 2)
                    throw error;
            }
        }
    }
    /**
     * End Facebook live video stream explicitly
     */
    static async stopFacebookLive(userId, accessToken, videoId) {
        try {
            console.log(`[Facebook Graph API] Ending live video ${videoId}...`);
            if (!accessToken.startsWith('mock_') && accessToken.length < 60) {
                console.log(`[Facebook] Skipping end API call for manual stream key`);
                return;
            }
            const isMockToken = accessToken.startsWith('mock_');
            if (isMockToken) {
                console.log(`[Facebook API] Simulated live video ending.`);
                return;
            }
            const params = new URLSearchParams({
                end_live_video: 'true',
                access_token: accessToken
            });
            const res = await fetch(`https://graph.facebook.com/v18.0/${videoId}`, {
                method: 'POST',
                body: params
            });
            if (!res.ok) {
                const errText = await res.text();
                console.error(`[Facebook API] Ending live video failed: ${errText}`);
                await db_1.default.log.create({
                    data: {
                        userId,
                        level: 'ERROR',
                        message: `Facebook LiveVideo end failed: ${errText.substring(0, 1000)}`
                    }
                }).catch(console.error);
            }
            else {
                console.log(`[Facebook API] Video ${videoId} successfully ended.`);
                await db_1.default.log.create({
                    data: {
                        userId,
                        level: 'INFO',
                        message: `Facebook Video ${videoId} successfully ended.`
                    }
                }).catch(console.error);
            }
        }
        catch (error) {
            console.error('[Facebook API Stop Error]:', error.message);
            await db_1.default.log.create({
                data: {
                    userId,
                    level: 'ERROR',
                    message: `Facebook API Stop Exception: ${error.message}`
                }
            }).catch(console.error);
        }
    }
    /**
     * Concurrent PATCH requests to update live broadcast metadata before starting the streams
     */
    static async updateMetadata(userId, title, description) {
        try {
            const user = await db_1.default.user.findUnique({
                where: { id: userId },
                include: { streamState: true }
            });
            if (!user || !user.streamState) {
                throw new Error('User or StreamState not found');
            }
            const promises = [];
            // Update YouTube Broadcast details
            if (user.googleAccessToken && user.streamState.youtubeBroadcastId) {
                const ytPromise = async () => {
                    if (user.googleAccessToken.startsWith('mock_'))
                        return;
                    await fetch('https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet', {
                        method: 'PUT',
                        headers: {
                            'Authorization': `Bearer ${user.googleAccessToken}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            id: user.streamState.youtubeBroadcastId,
                            snippet: {
                                title,
                                description,
                                scheduledStartTime: new Date().toISOString()
                            }
                        })
                    });
                };
                promises.push(ytPromise());
            }
            // Update Facebook Video metadata
            if (user.facebookAccessToken && user.streamState.facebookLiveVideoId) {
                const fbPromise = async () => {
                    if (user.facebookAccessToken.startsWith('mock_'))
                        return;
                    const params = new URLSearchParams({
                        title,
                        description,
                        access_token: user.facebookAccessToken
                    });
                    await fetch(`https://graph.facebook.com/v18.0/${user.streamState.facebookLiveVideoId}`, {
                        method: 'POST',
                        body: params
                    });
                };
                promises.push(fbPromise());
            }
            await Promise.all(promises);
            return { success: true };
        }
        catch (error) {
            console.error('Update platforms metadata error:', error.message);
            return { success: false };
        }
    }
    /**
     * Upload thumbnail representations to Facebook and YouTube API card configurations
     */
    static async uploadThumbnails(userId, base64Image) {
        try {
            const user = await db_1.default.user.findUnique({
                where: { id: userId },
                include: { streamState: true }
            });
            if (!user || !user.streamState) {
                throw new Error('User or StreamState not found');
            }
            const imageBuffer = Buffer.from(base64Image, 'base64');
            const promises = [];
            // Upload to YouTube thumbnails endpoint
            if (user.googleAccessToken && user.streamState.youtubeBroadcastId) {
                const ytPromise = async () => {
                    if (user.googleAccessToken.startsWith('mock_'))
                        return;
                    await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${user.streamState.youtubeBroadcastId}`, {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${user.googleAccessToken}`,
                            'Content-Type': 'image/jpeg'
                        },
                        body: imageBuffer
                    });
                };
                promises.push(ytPromise());
            }
            // Upload to Facebook Live Video thumbnail endpoint
            if (user.facebookAccessToken && user.streamState.facebookLiveVideoId) {
                const fbPromise = async () => {
                    if (user.facebookAccessToken.startsWith('mock_'))
                        return;
                    // Facebook API updates video cover/thumbnail via multipart or URL, simulating the payload:
                    const formData = new FormData();
                    const blob = new Blob([imageBuffer], { type: 'image/jpeg' });
                    formData.append('image', blob, 'thumbnail.jpg');
                    formData.append('access_token', user.facebookAccessToken);
                    await fetch(`https://graph.facebook.com/v18.0/${user.streamState.facebookLiveVideoId}/thumbnails`, {
                        method: 'POST',
                        body: formData
                    });
                };
                promises.push(fbPromise());
            }
            await Promise.all(promises);
            return { success: true };
        }
        catch (error) {
            console.error('Upload platforms thumbnail error:', error.message);
            return { success: false };
        }
    }
}
exports.PlatformService = PlatformService;
//# sourceMappingURL=platform.service.js.map