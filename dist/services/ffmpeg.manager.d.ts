import WebSocket from 'ws';
export declare class FFmpegManager {
    private static activeProcesses;
    private static activeSockets;
    /**
     * Register WebSocket client
     */
    static registerSocket(userId: number, socket: WebSocket): void;
    /**
     * Push real-time event notifications to Flutter frontend client
     */
    static notifyUser(userId: number, payload: {
        type: string;
        [key: string]: any;
    }): void;
    /**
     * Spawn fluent-ffmpeg child process to relay input to YouTube and Facebook Live.
     * Absolute zero-transcoding configuration copy (-c copy) is used to preserve server CPU.
     */
    static startRelay(userId: number, sourceUrl: string, destinations: {
        youtube: string;
        facebook: string;
    }): void;
    /**
     * Terminate active FFmpeg process
     */
    static stopRelay(userId: number): void;
}
//# sourceMappingURL=ffmpeg.manager.d.ts.map