"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FFmpegManager = void 0;
const fluent_ffmpeg_1 = __importDefault(require("fluent-ffmpeg"));
const ws_1 = __importDefault(require("ws"));
const db_1 = __importDefault(require("./db"));
class FFmpegManager {
    // Store active FFmpeg processes: userId -> ChildProcess
    static activeProcesses = new Map();
    // Store active WebSocket connections: userId -> WebSocket
    static activeSockets = new Map();
    /**
     * Register WebSocket client
     */
    static registerSocket(userId, socket) {
        this.activeSockets.set(userId, socket);
        console.log(`[WebSocket] Client registered for User ID: ${userId}`);
        // Send initial status check
        const isStreaming = this.activeProcesses.has(userId);
        socket.send(JSON.stringify({
            type: 'STATUS_UPDATE',
            status: isStreaming ? 'STREAMING' : 'IDLE',
            message: isStreaming ? 'Stream is currently broadcasting live.' : 'Ready to broadcast.'
        }));
        socket.on('close', () => {
            this.activeSockets.delete(userId);
            console.log(`[WebSocket] Client disconnected for User ID: ${userId}`);
        });
    }
    /**
     * Push real-time event notifications to Flutter frontend client
     */
    static notifyUser(userId, payload) {
        const socket = this.activeSockets.get(userId);
        if (socket && socket.readyState === ws_1.default.OPEN) {
            socket.send(JSON.stringify(payload));
        }
    }
    /**
     * Spawn fluent-ffmpeg child process to relay input to YouTube and Facebook Live.
     * Absolute zero-transcoding configuration copy (-c copy) is used to preserve server CPU.
     */
    static startRelay(userId, sourceUrl, destinations) {
        // If process already exists, terminate it first to avoid ports collision
        if (this.activeProcesses.has(userId)) {
            console.log(`[FFmpeg Manager] Process already active for User ${userId}. Stopping first...`);
            this.stopRelay(userId);
        }
        if (!destinations.youtube && !destinations.facebook) {
            console.warn(`[FFmpeg Manager] No valid output destinations for User ${userId}. Aborting.`);
            this.notifyUser(userId, {
                type: 'STREAM_ERROR',
                error: 'No active ingest destinations found. Please configure YouTube/Facebook settings.'
            });
            return;
        }
        console.log(`[FFmpeg Manager] Initializing zero-transcode relay pipeline for User ${userId}`);
        console.log(`Source: ${sourceUrl}`);
        console.log(`YouTube Ingest: ${destinations.youtube ? 'Configured' : 'None'}`);
        console.log(`Facebook Ingest: ${destinations.facebook ? 'Configured' : 'None'}`);
        try {
            const command = (0, fluent_ffmpeg_1.default)();
            // Configure stream source input
            command.input(sourceUrl);
            // Add input options with zero latency and buffer flags
            const isDirectListen = sourceUrl.includes('listen=1') || sourceUrl.includes('?listen');
            const inputOpts = [
                '-f flv',
                '-rtmp_live live',
                '-analyzeduration 500000',
                '-probesize 500000',
                '-fflags +nobuffer+discardcorrupt',
                '-flags +low_delay',
                '-rw_timeout 15000000'
            ];
            if (isDirectListen) {
                inputOpts.unshift('-listen 1');
            }
            command.inputOptions(inputOpts);
            // Configure multi-stream destination outputs.
            // -c copy is mandatory to duplicate the H.264 video and AAC audio bitstreams directly
            // preserving server CPU cycles.
            const validDestinations = [];
            if (destinations.youtube)
                validDestinations.push(destinations.youtube);
            if (destinations.facebook)
                validDestinations.push(destinations.facebook);
            if (validDestinations.length === 0) {
                console.warn(`[FFmpeg Manager] No valid output destinations for User ${userId}. Aborting.`);
                this.notifyUser(userId, {
                    type: 'STREAM_ERROR',
                    error: 'No active ingest destinations found. Please configure YouTube/Facebook settings.'
                });
                return;
            }
            if (validDestinations.length > 1) {
                // Multi-streaming: Send duplicate stream directly to each destination using standard FLV outputs.
                // Using direct FLV outputs preserves video sequence headers (H.264 SPS/PPS & AAC) intact for both endpoints,
                // matching the exact smooth performance of solo live mode without packet-drop header corruption.
                validDestinations.forEach(url => {
                    const formattedUrl = url.includes('rtmps://') && !url.includes('tls_verify=')
                        ? `${url}${url.includes('?') ? '&' : '?'}tls_verify=0`
                        : url;
                    command
                        .output(formattedUrl)
                        .outputOptions([
                        '-c copy',
                        '-f flv',
                        '-flvflags no_duration_filesize',
                        '-max_interleave_delta 0'
                    ]);
                });
            }
            else {
                // Single streaming: push directly to the single active destination with low latency options
                const singleDest = validDestinations[0];
                const formattedUrl = singleDest.includes('rtmps://') && !singleDest.includes('tls_verify=')
                    ? `${singleDest}${singleDest.includes('?') ? '&' : '?'}tls_verify=0`
                    : singleDest;
                command
                    .output(formattedUrl)
                    .outputOptions([
                    '-c copy',
                    '-f flv',
                    '-flvflags no_duration_filesize',
                    '-max_interleave_delta 0'
                ]);
            }
            // Capture standard event logs
            command
                .on('start', (commandLine) => {
                console.log(`[FFmpeg Subprocess Started] Command: ${commandLine}`);
                this.notifyUser(userId, {
                    type: 'STATUS_UPDATE',
                    status: 'STREAMING',
                    message: 'Live broadcast connected and relaying successfully!'
                });
            })
                .on('stderr', (stderrLine) => {
                // Log parsing for bitrates and frame transfers (e.g. frame=  100 fps= 30 size=   500kB)
                if (stderrLine.includes('frame=') && stderrLine.includes('fps=')) {
                    const bitrateMatch = stderrLine.match(/bitrate=\s*([\d\.]+\w+\/s)/);
                    const fpsMatch = stderrLine.match(/fps=\s*([\d\.]+)/);
                    const stats = {
                        bitrate: bitrateMatch ? bitrateMatch[1] : 'Unknown',
                        fps: fpsMatch ? fpsMatch[1] : '30',
                        timestamp: new Date().toISOString()
                    };
                    this.notifyUser(userId, {
                        type: 'STREAM_STATS',
                        stats
                    });
                }
            })
                .on('error', (err, stdout, stderr) => {
                const isKilled = err.message.includes('SIGINT') || err.message.includes('SIGTERM') || err.message.includes('ffmpeg was killed with signal');
                if (isKilled) {
                    console.log(`[FFmpeg User ${userId}] Process terminated normally via signal.`);
                    return;
                }
                console.error(`[FFmpeg Error User ${userId}]:`, err.message);
                let userFriendlyMessage = err.message;
                if (err.message.includes('4294967274') || err.message.includes('Conversion failed')) {
                    userFriendlyMessage = 'Remote destination rejected the stream. Please verify your YouTube and Facebook account authorization or stream keys.';
                }
                this.notifyUser(userId, {
                    type: 'STREAM_ERROR',
                    error: `FFmpeg connection failed: ${userFriendlyMessage}`
                });
                this.activeProcesses.delete(userId);
            })
                .on('end', () => {
                console.log(`[FFmpeg End User ${userId}] Relaying pipeline stopped.`);
                this.notifyUser(userId, {
                    type: 'STATUS_UPDATE',
                    status: 'IDLE',
                    message: 'Live stream finished.'
                });
                this.activeProcesses.delete(userId);
            });
            // Execute process
            const childProcess = command.run();
            this.activeProcesses.set(userId, childProcess);
            // Update DB record
            db_1.default.log.create({
                data: {
                    userId,
                    level: 'INFO',
                    message: 'Relay server spawned FFmpeg process to duplicate stream channels.'
                }
            }).catch(console.error);
        }
        catch (error) {
            console.error(`[FFmpeg Spawn Exception User ${userId}]:`, error);
            this.notifyUser(userId, {
                type: 'STREAM_ERROR',
                error: `Failed to initialize media processor: ${error.message}`
            });
        }
    }
    /**
     * Terminate active FFmpeg process
     */
    static stopRelay(userId) {
        const process = this.activeProcesses.get(userId);
        if (process) {
            console.log(`[FFmpeg Manager] Killing stream process for User ${userId}`);
            try {
                // Kill subprocess gracefully
                process.kill('SIGINT');
            }
            catch (err) {
                console.error('Error killing FFmpeg process:', err);
            }
            this.activeProcesses.delete(userId);
            this.notifyUser(userId, {
                type: 'STATUS_UPDATE',
                status: 'IDLE',
                message: 'Broadcasting stopped.'
            });
        }
    }
}
exports.FFmpegManager = FFmpegManager;
//# sourceMappingURL=ffmpeg.manager.js.map