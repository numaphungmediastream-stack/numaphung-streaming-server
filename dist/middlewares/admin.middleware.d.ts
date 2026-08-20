import { Request, Response, NextFunction } from 'express';
export interface AdminRequest extends Request {
    admin?: {
        username: string;
        role: string;
    };
}
export declare const authenticateAdmin: (req: AdminRequest, res: Response, next: NextFunction) => void;
//# sourceMappingURL=admin.middleware.d.ts.map