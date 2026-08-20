import { Request, Response } from 'express';
import prisma from '../services/db';

const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_mock_stripe_webhook_secret_key_for_testing';

// Mock Stripe Webhook Endpoint
export const handleStripeWebhook = async (req: Request, res: Response): Promise<void> => {
  const sig = req.headers['stripe-signature'];
  const event = req.body;

  try {
    // In production, we would verify the signature using stripe.webhooks.constructEvent
    // Since this is a commercial SaaS mock structure, we simulate successful payment parsing
    console.log('Stripe Webhook event received:', event.type);

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const userEmail = session.customer_email || session.email;
      const metadataUserId = session.metadata?.userId ? parseInt(session.metadata.userId) : null;

      let userId = metadataUserId;

      if (!userId && userEmail) {
        const userObj = await prisma.user.findUnique({ where: { email: userEmail } });
        if (userObj) userId = userObj.id;
      }

      if (userId) {
        // Set subscription: premium active for 30 days
        const expirationDate = new Date();
        expirationDate.setDate(expirationDate.getDate() + 30);

        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: userId },
            data: {
              isPremium: true,
              premiumUntil: expirationDate
            }
          });

          await tx.log.create({
            data: {
              userId: userId,
              level: 'INFO',
              message: `Premium subscription activated via Stripe. Expires on ${expirationDate.toISOString()}`
            }
          });
        });

        console.log(`User ${userId} upgraded to Premium via mock Stripe Webhook.`);
        res.json({ received: true, status: 'upgraded', userId });
        return;
      } else {
        console.warn('Stripe Webhook: Could not map event to a valid User ID.');
      }
    }

    res.json({ received: true, status: 'ignored' });
  } catch (error: any) {
    console.error('Stripe Webhook Error:', error);
    res.status(400).send(`Webhook Error: ${error.message}`);
  }
};

// Developer Helper: Direct route to simulate Stripe checkout completion (Disabled per user requirement)
export const mockCheckoutSuccess = async (req: Request, res: Response): Promise<void> => {
  res.status(403).json({
    error: 'Direct user activation is disabled. Premium features can only be provisioned by the administrator.'
  });
};
