import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
export declare const updateStreamMetadata: (req: AuthenticatedRequest, res: Response) => Promise<void>;
export declare const uploadThumbnail: (req: AuthenticatedRequest, res: Response) => Promise<void>;
export declare const goLiveHandshake: (req: AuthenticatedRequest, res: Response) => Promise<void>;
export declare const stopLiveStream: (req: AuthenticatedRequest, res: Response) => Promise<void>;
export declare const validateStream: (req: any, res: Response) => Promise<void>;
//# sourceMappingURL=stream.controller.d.ts.map