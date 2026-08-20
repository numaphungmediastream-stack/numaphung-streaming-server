import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import prisma from '../services/db';

const JWT_SECRET = process.env.JWT_SECRET || 'ag_streaming_super_secret_jwt_key_2026_prod';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin_secure_password_2026';

export const adminLogin = async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    if (username !== ADMIN_USERNAME || password !== ADMIN_PASSWORD) {
      res.status(401).json({ error: 'Invalid admin credentials' });
      return;
    }

    // Generate JWT token with admin role
    const token = jwt.sign(
      { id: 0, email: 'admin@agstreaming.com', role: 'admin' },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      message: 'Admin login successful',
      token,
      admin: { username }
    });
  } catch (error: any) {
    console.error('Admin login error:', error);
    res.status(500).json({ error: 'Internal server error during admin login' });
  }
};

export const listUsers = async (req: Request, res: Response): Promise<void> => {
  try {
    const users = await prisma.user.findMany({
      select: {
        id: true,
        email: true,
        isPremium: true,
        premiumUntil: true,
        createdAt: true,
        streamState: {
          select: {
            title: true,
            description: true,
            thumbnailPath: true,
            isActive: true,
            startedAt: true,
            youtubeIngestUrl: true,
            facebookIngestUrl: true
          }
        },
        logs: {
          orderBy: { timestamp: 'desc' },
          take: 10,
          select: {
            id: true,
            level: true,
            message: true,
            timestamp: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    res.json({ users });
  } catch (error: any) {
    console.error('List users error:', error);
    res.status(500).json({ error: 'Internal server error listing users' });
  }
};

export const updatePremiumDuration = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { isPremium, durationDays } = req.body; // durationDays can be number of days from now, or 0 to revoke

    const userId = parseInt(id);
    if (isNaN(userId)) {
      res.status(400).json({ error: 'Invalid user ID' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    let premiumUntilDate: Date | null = null;
    let premiumStatus = !!isPremium;

    if (premiumStatus && durationDays && durationDays > 0) {
      const date = new Date();
      date.setDate(date.getDate() + parseInt(durationDays));
      premiumUntilDate = date;
    } else if (!premiumStatus) {
      premiumStatus = false;
      premiumUntilDate = null;
    } else {
      // If isPremium is true but no days passed, keep existing date or set default 30 days
      const date = user.premiumUntil ? new Date(user.premiumUntil) : new Date();
      if (!user.premiumUntil) date.setDate(date.getDate() + 30);
      premiumUntilDate = date;
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        isPremium: premiumStatus,
        premiumUntil: premiumUntilDate
      }
    });

    await prisma.log.create({
      data: {
        userId: userId,
        level: 'INFO',
        message: `Premium status updated by Admin. isPremium=${premiumStatus}, premiumUntil=${premiumUntilDate?.toISOString() || 'N/A'}`
      }
    });

    res.json({
      message: 'User premium status updated successfully',
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        isPremium: updatedUser.isPremium,
        premiumUntil: updatedUser.premiumUntil
      }
    });
  } catch (error: any) {
    console.error('Update premium duration error:', error);
    res.status(500).json({ error: 'Internal server error updating premium duration' });
  }
};
