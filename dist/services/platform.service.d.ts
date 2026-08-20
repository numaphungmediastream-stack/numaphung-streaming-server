export interface StreamDestinations {
    youtubeBroadcastId?: string;
    youtubeStreamId?: string;
    youtubeIngestUrl?: string;
    facebookLiveVideoId?: string;
    facebookIngestUrl?: string;
}
export interface StreamDestinations {
    youtubeBroadcastId?: string;
    youtubeStreamId?: string;
    youtubeIngestUrl?: string;
    facebookLiveVideoId?: string;
    facebookIngestUrl?: string;
}
export declare class PlatformService {
    /**
     * Refreshes the Google OAuth access token using the stored refresh token
     */
    static refreshGoogleToken(userId: number): Promise<string>;
    /**
     * YouTube Live API Insertion (liveBroadcasts, liveStreams, bind)
     */
    static setupYouTubeLive(userId: number, accessToken: string, title: string, description: string): Promise<{
        broadcastId: string;
        streamId: string;
        ingestUrl: string;
    }>;
    /**
     * Facebook Live Graph API Integration (/me/live_videos)
     */
    static setupFacebookLive(accessToken: string, title: string, description: string): Promise<{
        videoId: string;
        ingestUrl: string;
    }>;
    /**
     * Transition YouTube Broadcast status to 'complete' to end the stream
     */
    static stopYouTubeLive(userId: number, accessToken: string, broadcastId: string): Promise<void>;
    /**
     * End Facebook live video stream explicitly
     */
    static stopFacebookLive(userId: number, accessToken: string, videoId: string): Promise<void>;
    /**
     * Concurrent PATCH requests to update live broadcast metadata before starting the streams
     */
    static updateMetadata(userId: number, title: string, description: string): Promise<{
        success: boolean;
    }>;
    /**
     * Upload thumbnail representations to Facebook and YouTube API card configurations
     */
    static uploadThumbnails(userId: number, base64Image: string): Promise<{
        success: boolean;
    }>;
}
//# sourceMappingURL=platform.service.d.ts.map