"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkPremiumSubscription = void 0;
const db_1 = __importDefault(require("../services/db"));
const checkPremiumSubscription = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'User context not found' });
            return;
        }
        // Fetch user directly from DB to verify subscription status in real-time
        const user = await db_1.default.user.findUnique({
            where: { id: req.user.id }
        });
        if (!user) {
            res.status(404).json({ error: 'User not found' });
            return;
        }
        const now = new Date();
        const isPremium = user.isPremium;
        const premiumUntil = user.premiumUntil;
        // Check if subscription exists and is not expired
        const hasActiveSubscription = isPremium && premiumUntil && premiumUntil > now;
        if (!hasActiveSubscription) {
            // Log subscription rejection in the db logs
            await db_1.default.log.create({
                data: {
                    userId: user.id,
                    level: 'WARNING',
                    message: 'API access denied: Premium subscription expired or inactive.'
                }
            });
            res.status(403).json({
                error: 'Premium subscription required',
                code: 'SUBSCRIPTION_EXPIRED',
                isPremium: false,
                premiumUntil: premiumUntil
            });
            return;
        }
        next();
    }
    catch (error) {
        console.error('Subscription verification error:', error);
        res.status(500).json({ error: 'Internal server error verifying subscription' });
    }
};
exports.checkPremiumSubscription = checkPremiumSubscription;
//# sourceMappingURL=subscription.middleware.js.map