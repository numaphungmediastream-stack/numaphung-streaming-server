import { Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import prisma from '../services/db';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { PlatformService } from '../services/platform.service';
import { FFmpegManager } from '../services/ffmpeg.manager';

// Helper to save base64 thumbnail image to disk
const saveThumbnailFromBase64 = (userId: number, base64Str: string): string => {
  const uploadsDir = path.join(__dirname, '../../uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  
  // Strip metadata prefix if exists (e.g. data:image/png;base64,)
  const cleanBase64 = base64Str.replace(/^data:image\/\w+;base64,/, '');
  const imageBuffer = Buffer.from(cleanBase64, 'base64');
  
  const fileName = `thumb_user_${userId}_${Date.now()}.jpg`;
  const filePath = path.join(uploadsDir, fileName);
  fs.writeFileSync(filePath, imageBuffer);
  
  return `/uploads/${fileName}`;
};

export const updateStreamMetadata = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const { title, description } = req.body;

    if (!title) {
      res.status(400).json({ error: 'Title is required' });
      return;
    }

    const updatedState = await prisma.streamState.update({
      where: { userId: req.user.id },
      data: {
        title,
        description: description || ''
      }
    });

    // Fire off async metadata updates to connected platforms (non-blocking)
    PlatformService.updateMetadata(req.user.id, title, description || '');

    await prisma.log.create({
      data: {
        userId: req.user.id,
        level: 'INFO',
        message: `Stream metadata updated: Title='${title}'`
      }
    });

    res.json({
      message: 'Metadata updated successfully',
      streamState: updatedState
    });
  } catch (error: any) {
    console.error('Update stream metadata error:', error);
    res.status(500).json({ error: 'Internal server error updating metadata' });
  }
};

export const uploadThumbnail = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    let imagePath = '';
    let base64Image = '';

    // Handle base64 upload in body
    if (req.body.thumbnailBase64) {
      base64Image = req.body.thumbnailBase64;
      imagePath = saveThumbnailFromBase64(req.user.id, base64Image);
    } 
    // Handle multipart upload from multer
    else if (req.file) {
      imagePath = `/uploads/${req.file.filename}`;
      const fileBuffer = fs.readFileSync(req.file.path);
      base64Image = fileBuffer.toString('base64');
    } else {
      res.status(400).json({ error: 'No image uploaded (must send thumbnailBase64 or multipart image)' });
      return;
    }

    const updatedState = await prisma.streamState.update({
      where: { userId: req.user.id },
      data: { thumbnailPath: imagePath }
    });

    // Fire off async thumbnail updates to platforms
    if (base64Image) {
      PlatformService.uploadThumbnails(req.user.id, base64Image);
    }

    await prisma.log.create({
      data: {
        userId: req.user.id,
        level: 'INFO',
        message: `Stream thumbnail updated. Image path: ${imagePath}`
      }
    });

    res.json({
      message: 'Thumbnail uploaded successfully',
      thumbnailPath: imagePath,
      streamState: updatedState
    });
  } catch (error: any) {
    console.error('Upload thumbnail error:', error);
    res.status(500).json({ error: 'Internal server error uploading thumbnail' });
  }
};

export const goLiveHandshake = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const { platforms } = req.body;
    const selectedPlatforms = Array.isArray(platforms) ? platforms : ['youtube', 'facebook'];

    if (selectedPlatforms.length === 0) {
      res.status(400).json({ error: 'At least one target platform must be selected' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: { streamState: true }
    });

    if (!user || !user.streamState) {
      res.status(404).json({ error: 'User profile not found' });
      return;
    }

    const now = new Date();
    const isPremium = user.isPremium && user.premiumUntil && user.premiumUntil > now;

    if (!isPremium && selectedPlatforms.length > 1) {
      await prisma.log.create({
        data: {
          userId: user.id,
          level: 'WARNING',
          message: `Go Live handshake rejected: Free user requested multi-streaming (${selectedPlatforms.join(', ')}).`
        }
      });
      res.status(403).json({
        error: 'Free tier users can only stream to one platform at a time. Upgrade to premium to stream to multiple platforms simultaneously.',
        code: 'MULTI_STREAM_RESTRICTED'
      });
      return;
    }

    const googleToken = user.googleAccessToken || `mock_google_token_${user.id}`;
    const facebookToken = user.facebookAccessToken || `mock_facebook_token_${user.id}`;

    console.log(`[Handshake] Spawning platform channels for user ${user.id} (selected: ${selectedPlatforms.join(', ')})...`);

    const runYoutube = selectedPlatforms.includes('youtube');
    const runFacebook = selectedPlatforms.includes('facebook');

    const ytPromise = runYoutube
      ? PlatformService.setupYouTubeLive(user.id, googleToken, user.streamState.title, user.streamState.description)
      : Promise.resolve({ broadcastId: null, streamId: null, ingestUrl: null });

    const fbPromise = runFacebook
      ? PlatformService.setupFacebookLive(facebookToken, user.streamState.title, user.streamState.description)
      : Promise.resolve({ videoId: null, ingestUrl: null });

    const [ytResult, fbResult] = await Promise.all([ytPromise, fbPromise]);

    const streamToken = crypto.randomBytes(24).toString('hex');
    const hostHeader = req.headers.host || '';
    const requestHost = hostHeader.split(':')[0] || req.hostname || '127.0.0.1';
    const serverHost = process.env.SERVER_IP || requestHost;
    const securePublishUrl = `rtmp://${serverHost}:1935/live/${user.id}?token=${streamToken}`;

    const updatedState = await prisma.streamState.update({
      where: { userId: user.id },
      data: {
        youtubeBroadcastId: ytResult.broadcastId,
        youtubeStreamId: ytResult.streamId,
        youtubeIngestUrl: ytResult.ingestUrl,
        facebookLiveVideoId: fbResult.videoId,
        facebookIngestUrl: fbResult.ingestUrl,
        streamToken,
        isActive: true,
        startedAt: new Date()
      }
    });

    // If a thumbnail was previously uploaded, push it to the platforms now that broadcast IDs are created
    if (user.streamState.thumbnailPath) {
      try {
        const uploadsDir = path.join(__dirname, '../../uploads');
        const fileName = path.basename(user.streamState.thumbnailPath);
        const absolutePath = path.join(uploadsDir, fileName);
        if (fs.existsSync(absolutePath)) {
          const base64Image = fs.readFileSync(absolutePath).toString('base64');
          console.log(`[Handshake] Uploading saved thumbnail to platforms for user ${user.id}...`);
          PlatformService.uploadThumbnails(user.id, base64Image).catch(err => {
            console.error('[Handshake Thumbnail Upload Error]:', err);
          });
        } else {
          console.warn(`[Handshake] Thumbnail file not found on disk at: ${absolutePath}`);
        }
      } catch (thumbError) {
        console.error('[Handshake] Error reading thumbnail for platform upload:', thumbError);
      }
    }

    await prisma.log.create({
      data: {
        userId: user.id,
        level: 'INFO',
        message: `Go Live Handshake generated streamToken. Platforms chosen: ${selectedPlatforms.join(', ')}`
      }
    });

    res.json({
      message: 'Go Live handshake successful. Ready to ingest.',
      publishUrl: securePublishUrl,
      streamToken,
      userId: user.id,
      destinations: {
        youtube: ytResult.ingestUrl || '',
        facebook: fbResult.ingestUrl || ''
      },
      streamState: updatedState
    });
  } catch (error: any) {
    console.error('Go Live Handshake error:', error);
    res.status(500).json({ error: error.message || 'Internal server error preparing streams' });
  }
};

export const stopLiveStream = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: { streamState: true }
    });

    if (!user || !user.streamState) {
      res.status(404).json({ error: 'Stream profile not found' });
      return;
    }

    // Stop local FFmpeg relay process
    FFmpegManager.stopRelay(user.id);

    // Call platform termination APIs asynchronously to prevent hanging the client response
    const googleToken = user.googleAccessToken || `mock_google_token_${user.id}`;
    const facebookToken = user.facebookAccessToken || `mock_facebook_token_${user.id}`;

    if (user.streamState.youtubeBroadcastId) {
      PlatformService.stopYouTubeLive(user.id, googleToken, user.streamState.youtubeBroadcastId).catch(err => {
        console.error('[Stop stream] YouTube stop error:', err);
      });
    }

    if (user.streamState.facebookLiveVideoId) {
      PlatformService.stopFacebookLive(user.id, facebookToken, user.streamState.facebookLiveVideoId).catch(err => {
        console.error('[Stop stream] Facebook stop error:', err);
      });
    }

    const updatedState = await prisma.streamState.update({
      where: { userId: user.id },
      data: {
        isActive: false,
        streamToken: null,
        startedAt: null,
        youtubeBroadcastId: null,
        youtubeStreamId: null,
        youtubeIngestUrl: null,
        facebookLiveVideoId: null,
        facebookIngestUrl: null
      }
    });

    await prisma.log.create({
      data: {
        userId: user.id,
        level: 'INFO',
        message: 'Live stream terminated by user.'
      }
    });

    res.json({
      message: 'Broadcast terminated successfully',
      streamState: updatedState
    });
  } catch (error: any) {
    console.error('Stop live stream error:', error);
    res.status(500).json({ error: 'Internal server error terminating broadcast' });
  }
};

export const validateStream = async (req: any, res: Response): Promise<void> => {
  try {
    const userIdStr = req.body.name || req.query.name;
    const token = req.body.token || req.query.token;

    if (!userIdStr || !token) {
      console.warn('[Stream Guard] Validation rejected: name (userId) or token missing.');
      res.status(401).send('Validation parameters missing.');
      return;
    }

    const userId = parseInt(userIdStr as string);

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { streamState: true }
    });

    if (!user || !user.streamState) {
      console.warn(`[Stream Guard] Validation rejected: User ID ${userId} does not exist.`);
      res.status(404).send('User not found.');
      return;
    }

    if (user.streamState.streamToken !== token) {
      console.warn(`[Stream Guard] RTMP Rejected: Token mismatch for User ID ${userId}.`);
      res.status(403).send('Invalid stream token.');
      return;
    }

    console.log(`[Stream Guard] Connection authorized for User ID: ${userId}`);

    const localIngestSource = `rtmp://127.0.0.1:1935/live/${userId}`;
    FFmpegManager.startRelay(userId, localIngestSource, {
      youtube: user.streamState.youtubeIngestUrl || '',
      facebook: user.streamState.facebookIngestUrl || ''
    });

    res.status(200).send('OK');
  } catch (error: any) {
    console.error('[Stream Guard Exception]:', error);
    res.status(500).send('Internal validation error.');
  }
};
