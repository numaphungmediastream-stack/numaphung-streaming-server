import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth.middleware';
import prisma from '../services/db';

export const checkPremiumSubscription = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'User context not found' });
      return;
    }

    // Fetch user directly from DB to verify subscription status in real-time
    const user = await prisma.user.findUnique({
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
      await prisma.log.create({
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
  } catch (error: any) {
    console.error('Subscription verification error:', error);
    res.status(500).json({ error: 'Internal server error verifying subscription' });
  }
};
