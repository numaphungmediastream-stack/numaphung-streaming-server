import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'ag_streaming_super_secret_jwt_key_2026_prod';

export interface AdminRequest extends Request {
  admin?: {
    username: string;
    role: string;
  };
}

export const authenticateAdmin = (
  req: AdminRequest,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    res.status(401).json({ error: 'Admin access token missing' });
    return;
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      res.status(403).json({ error: 'Invalid or expired admin token' });
      return;
    }

    const payload = decoded as { id: number; email: string; role?: string };
    
    if (payload.role !== 'admin') {
      res.status(403).json({ error: 'Access denied: Admin privileges required' });
      return;
    }

    req.admin = {
      username: 'admin',
      role: 'admin'
    };
    next();
  });
};
