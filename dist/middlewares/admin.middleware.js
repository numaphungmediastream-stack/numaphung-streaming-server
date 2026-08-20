"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.authenticateAdmin = void 0;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const JWT_SECRET = process.env.JWT_SECRET || 'ag_streaming_super_secret_jwt_key_2026_prod';
const authenticateAdmin = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) {
        res.status(401).json({ error: 'Admin access token missing' });
        return;
    }
    jsonwebtoken_1.default.verify(token, JWT_SECRET, (err, decoded) => {
        if (err) {
            res.status(403).json({ error: 'Invalid or expired admin token' });
            return;
        }
        const payload = decoded;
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
exports.authenticateAdmin = authenticateAdmin;
//# sourceMappingURL=admin.middleware.js.map