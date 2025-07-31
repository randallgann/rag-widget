# Payment Processing Implementation Proposal

## Executive Summary

This document outlines a comprehensive strategy for implementing token-based payment processing in the YouTube Video Transcription Service. The recommended solution leverages Stripe for payment processing, integrated with our existing microservice architecture to provide real-time token consumption tracking and seamless user experience.

**Key Recommendations:**
- **Payment Processor:** Stripe (best-in-class APIs, microservice compatibility)
- **Billing Model:** Token-based pay-as-you-go with tiered pricing
- **Integration:** Real-time balance tracking integrated with chat-copilot service
- **Free Trial:** 10,000 tokens or 7 days, whichever comes first
- **Minimum Purchase:** $10 (50,000 tokens)

**Financial Projections:**
- **Break-even:** ~50 paying users
- **Revenue at 100 users:** $30,600 annually
- **Profit Margin:** 85-90%

---

## 1. Business Requirements Analysis

### Current Application Architecture
Our application consists of 6 microservices:
1. **API Service** (TypeScript/Express) - Main backend and dashboard UI
2. **Chat Copilot WebAPI** - Semantic kernel service for AI interactions
3. **PostgreSQL** - Primary database
4. **Qdrant** - Vector database for embeddings
5. **YouTube Video Transcriptor** - Video processing service
6. **Frontend** - React-based user interface

### Payment Processing Requirements

**Primary Use Case:**
- Users consume tokens during chat interactions with their YouTube channel content
- Token consumption varies based on interaction complexity (100-2000 tokens per message)
- Users need ability to quickly purchase more tokens when running low
- Real-time balance tracking and enforcement required

**Business Rules:**
- Free trial period with 10,000 tokens
- Minimum account value of $10 after trial expires
- Pay-as-you-go model with tiered pricing for volume discounts
- Integration with existing Auth0 authentication system
- Support for international payments and tax compliance

---

## 2. Payment Processor Evaluation

### Recommended Solution: Stripe

**Score: 9.5/10**

**Advantages:**
- **API Excellence:** World-class REST APIs with comprehensive TypeScript SDK
- **Microservice Compatibility:** Webhook architecture aligns with our Pub/Sub patterns
- **Usage-Based Billing:** Native support for consumption-based pricing models
- **Auth0 Integration:** Seamless integration with existing authentication
- **Global Scale:** Handles international payments with automatic tax calculation
- **PCI Compliance:** Stripe handles all compliance requirements
- **Developer Experience:** Superior documentation, testing tools, and community support
- **Webhook Reliability:** Industry-leading delivery guarantees with automatic retries

**Cost Structure:**
- **Processing Fees:** 2.9% + $0.30 per transaction
- **Monthly Cost Estimate:** ~$75 at $2,550 monthly revenue
- **No Setup Fees:** Free to get started

**Technical Benefits:**
```typescript
// Example: Simple payment intent creation
const paymentIntent = await stripe.paymentIntents.create({
  amount: 1000, // $10.00 in cents
  currency: 'usd',
  customer: user.stripeCustomerId,
  metadata: { tokens: '50000', user_id: userId }
});
```

### Alternative Considered: Paddle

**Score: 7/10**

**Advantages:**
- Merchant of record model handles tax compliance automatically
- Good for SaaS businesses with subscription focus
- EU VAT handling built-in

**Disadvantages:**
- Higher fees (5-7% vs Stripe's 2.9%)
- Less flexible for complex token-based billing
- Weaker API for real-time balance management
- Limited webhook customization

### Not Recommended: PayPal

**Score: 5/10**

**Why Not Suitable:**
- Poor developer experience for subscription billing
- Unreliable webhook delivery
- Not optimized for usage-based billing models
- Limited customization options

---

## 3. Token-Based Billing Model Design

### Pricing Strategy

**Free Trial Structure:**
- **Tokens:** 10,000 tokens (approximately 100 chat interactions)
- **Duration:** 7 days OR until tokens exhausted
- **Value Proposition:** Allows users to fully experience the service

**Paid Tier Pricing:**
```
Starter:   $10.00 → 50,000 tokens  ($0.0002/token)
Pro:       $25.00 → 150,000 tokens ($0.00017/token) - 15% savings
Business:  $50.00 → 350,000 tokens ($0.00014/token) - 30% savings
```

**Token Consumption Estimates:**
- **Basic chat message:** ~100 tokens
- **Complex query with transcript search:** ~200-500 tokens
- **Video summarization request:** ~1,000-2,000 tokens
- **System overhead per interaction:** ~50 tokens

### Revenue Projections

**Conservative Model (100 Active Paying Users):**
- 30% on Starter plan: 30 × $10 = $300/month
- 50% on Pro plan: 50 × $25 = $1,250/month
- 20% on Business plan: 20 × $50 = $1,000/month
- **Total Monthly Revenue:** $2,550
- **Annual Run Rate:** $30,600

**Growth Model (1,000 Active Paying Users):**
- **Annual Run Rate:** $306,000
- **Monthly Revenue:** $25,500

**Break-Even Analysis:**
- **Current Infrastructure Cost:** ~$330/month
- **Payment Processing Costs:** ~$95/month (at $2,550 revenue)
- **Total Operating Costs:** ~$425/month
- **Break-Even Point:** ~52 users on Starter plan

---

## 4. Technical Architecture Design

### Database Schema Enhancements

**Existing User Table Modifications:**
```sql
-- Add billing fields to users table
ALTER TABLE users ADD COLUMN stripe_customer_id VARCHAR(255);
ALTER TABLE users ADD COLUMN token_balance INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN subscription_status VARCHAR(50) DEFAULT 'trial';
ALTER TABLE users ADD COLUMN trial_tokens_remaining INTEGER DEFAULT 10000;
ALTER TABLE users ADD COLUMN trial_expires_at TIMESTAMP WITH TIME ZONE;
```

**New Billing Tables:**
```sql
-- Token transaction tracking
CREATE TABLE token_transactions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_type VARCHAR(50) NOT NULL, -- 'purchase', 'consumption', 'refund'
    tokens INTEGER NOT NULL,
    description TEXT,
    chat_session_id UUID REFERENCES chat_sessions(id),
    stripe_charge_id VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Subscription plan definitions
CREATE TABLE subscription_plans (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    price_cents INTEGER NOT NULL,
    tokens_included INTEGER NOT NULL,
    stripe_price_id VARCHAR(255) NOT NULL,
    is_active BOOLEAN DEFAULT TRUE
);

-- Payment intent tracking
CREATE TABLE payment_intents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id),
    stripe_payment_intent_id VARCHAR(255) NOT NULL,
    amount_cents INTEGER NOT NULL,
    tokens_to_credit INTEGER NOT NULL,
    status VARCHAR(50) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE
);
```

### Token Tracking Service Architecture

**Core Service Implementation:**
```typescript
// src/services/billing/tokenTrackingService.ts
export class TokenTrackingService {
  async consumeTokens(
    userId: string, 
    tokens: number, 
    sessionId: string,
    description?: string
  ): Promise<{ success: boolean; balance: number; trialTokens: number }> {
    const transaction = await sequelize.transaction();
    
    try {
      const user = await User.findByPk(userId, { transaction });
      if (!user) throw new Error('User not found');
      
      let tokensConsumed = 0;
      let trialTokensUsed = 0;
      let paidTokensUsed = 0;
      
      // Use trial tokens first
      if (user.trialTokensRemaining > 0) {
        trialTokensUsed = Math.min(tokens, user.trialTokensRemaining);
        tokensConsumed += trialTokensUsed;
      }
      
      // Use paid tokens if needed
      const remainingNeeded = tokens - tokensConsumed;
      if (remainingNeeded > 0) {
        if (user.tokenBalance >= remainingNeeded) {
          paidTokensUsed = remainingNeeded;
          tokensConsumed += paidTokensUsed;
        } else {
          await transaction.rollback();
          return { 
            success: false, 
            balance: user.tokenBalance, 
            trialTokens: user.trialTokensRemaining 
          };
        }
      }
      
      // Update user balances
      await user.update({
        trialTokensRemaining: user.trialTokensRemaining - trialTokensUsed,
        tokenBalance: user.tokenBalance - paidTokensUsed
      }, { transaction });
      
      // Record transaction
      await TokenTransaction.create({
        userId,
        transactionType: 'consumption',
        tokens: -tokens,
        chatSessionId: sessionId,
        description: description || `Token consumption for chat session`
      }, { transaction });
      
      await transaction.commit();
      
      // Broadcast balance update via WebSocket
      await this.broadcastBalanceUpdate(userId);
      
      return { 
        success: true, 
        balance: user.tokenBalance - paidTokensUsed,
        trialTokens: user.trialTokensRemaining - trialTokensUsed
      };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
  
  async addTokens(userId: string, tokens: number, stripeChargeId: string): Promise<void> {
    const transaction = await sequelize.transaction();
    
    try {
      await User.increment('tokenBalance', { 
        by: tokens, 
        where: { id: userId },
        transaction 
      });
      
      await TokenTransaction.create({
        userId,
        transactionType: 'purchase',
        tokens,
        stripeChargeId,
        description: `Token purchase: ${tokens} tokens`
      }, { transaction });
      
      await transaction.commit();
      await this.broadcastBalanceUpdate(userId);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
  
  private async broadcastBalanceUpdate(userId: string): Promise<void> {
    const user = await User.findByPk(userId);
    if (!user) return;
    
    const balanceData = {
      tokenBalance: user.tokenBalance,
      trialTokensRemaining: user.trialTokensRemaining,
      subscriptionStatus: user.subscriptionStatus
    };
    
    // Use existing WebSocket infrastructure
    io.to(`user_${userId}`).emit('balanceUpdate', balanceData);
  }
}
```

### Integration with Chat Service

**Enhanced Chat Service with Token Checking:**
```typescript
// src/services/chat/chatService.ts
export class ChatService {
  private tokenTracker = new TokenTrackingService();
  
  async sendChatMessage(
    chatId: string, 
    message: string, 
    channelId: string, 
    authToken: string, 
    userId: string
  ): Promise<any> {
    // Estimate token consumption based on message complexity
    const estimatedTokens = this.estimateTokenUsage(message);
    
    // Check and consume tokens
    const tokenResult = await this.tokenTracker.consumeTokens(
      userId, 
      estimatedTokens, 
      chatId,
      `Chat message: ${message.substring(0, 50)}...`
    );
    
    if (!tokenResult.success) {
      throw new InsufficientTokensError(
        'Insufficient tokens to process message',
        {
          required: estimatedTokens,
          available: tokenResult.balance + tokenResult.trialTokens,
          trialTokens: tokenResult.trialTokens,
          paidTokens: tokenResult.balance
        }
      );
    }
    
    try {
      // Proceed with existing chat logic
      const response = await this.sendMessageToKernel(chatId, message, channelId, authToken);
      
      // If actual consumption differs significantly, adjust
      const actualTokens = this.calculateActualTokenUsage(response);
      if (Math.abs(actualTokens - estimatedTokens) > estimatedTokens * 0.2) {
        await this.adjustTokenConsumption(userId, chatId, actualTokens - estimatedTokens);
      }
      
      return response;
    } catch (error) {
      // Refund tokens if message processing failed
      await this.refundTokens(userId, chatId, estimatedTokens);
      throw error;
    }
  }
  
  private estimateTokenUsage(message: string): number {
    // Basic estimation algorithm
    const baseTokens = 100;
    const wordCount = message.split(' ').length;
    const complexityMultiplier = this.detectComplexity(message);
    
    return Math.ceil(baseTokens + (wordCount * 2) * complexityMultiplier);
  }
  
  private detectComplexity(message: string): number {
    // Check for keywords that indicate complex operations
    const complexKeywords = ['summarize', 'analyze', 'compare', 'explain', 'research'];
    const hasComplexOperation = complexKeywords.some(keyword => 
      message.toLowerCase().includes(keyword)
    );
    
    return hasComplexOperation ? 2.5 : 1.0;
  }
}
```

---

## 5. Payment Processing Implementation

### Stripe Integration Architecture

**Payment Intent Creation:**
```typescript
// src/services/billing/stripeService.ts
export class StripeService {
  private stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
  
  async createPaymentIntent(
    userId: string, 
    tokenAmount: number
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    const user = await User.findByPk(userId);
    if (!user) throw new Error('User not found');
    
    // Calculate price based on token amount
    const plan = this.getOptimalPlan(tokenAmount);
    const amountCents = plan.price_cents;
    
    // Ensure Stripe customer exists
    if (!user.stripeCustomerId) {
      const customer = await this.stripe.customers.create({
        email: user.email,
        name: user.name,
        metadata: {
          auth0_id: user.auth0Id,
          user_id: userId
        }
      });
      
      await user.update({ stripeCustomerId: customer.id });
    }
    
    const paymentIntent = await this.stripe.paymentIntents.create({
      amount: amountCents,
      currency: 'usd',
      customer: user.stripeCustomerId,
      metadata: {
        user_id: userId,
        tokens_to_credit: tokenAmount.toString(),
        plan_name: plan.name
      },
      automatic_payment_methods: { enabled: true }
    });
    
    // Record payment intent in database
    await PaymentIntent.create({
      userId,
      stripePaymentIntentId: paymentIntent.id,
      amountCents,
      tokensToCedit: tokenAmount,
      status: 'created'
    });
    
    return {
      clientSecret: paymentIntent.client_secret!,
      paymentIntentId: paymentIntent.id
    };
  }
  
  private getOptimalPlan(tokenAmount: number): SubscriptionPlan {
    // Logic to determine the best plan for the requested token amount
    if (tokenAmount <= 50000) return STARTER_PLAN;
    if (tokenAmount <= 150000) return PRO_PLAN;
    return BUSINESS_PLAN;
  }
}
```

**Webhook Handler for Payment Events:**
```typescript
// src/api/controllers/webhookController.ts
export class WebhookController {
  async handleStripeWebhook(req: Request, res: Response): Promise<void> {
    const sig = req.headers['stripe-signature'] as string;
    let event: Stripe.Event;
    
    try {
      event = stripe.webhooks.constructEvent(
        req.body, 
        sig, 
        process.env.STRIPE_WEBHOOK_SECRET!
      );
    } catch (err) {
      logger.error('Webhook signature verification failed:', err);
      return res.status(400).send('Webhook signature verification failed');
    }
    
    try {
      switch (event.type) {
        case 'payment_intent.succeeded':
          await this.handleSuccessfulPayment(event.data.object as Stripe.PaymentIntent);
          break;
          
        case 'payment_intent.payment_failed':
          await this.handleFailedPayment(event.data.object as Stripe.PaymentIntent);
          break;
          
        case 'customer.subscription.updated':
          await this.handleSubscriptionUpdate(event.data.object as Stripe.Subscription);
          break;
          
        default:
          logger.info(`Unhandled event type: ${event.type}`);
      }
      
      res.json({ received: true });
    } catch (error) {
      logger.error('Error processing webhook:', error);
      res.status(500).send('Webhook processing failed');
    }
  }
  
  private async handleSuccessfulPayment(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    const userId = paymentIntent.metadata.user_id;
    const tokensToCredit = parseInt(paymentIntent.metadata.tokens_to_credit);
    
    // Update payment intent status
    await PaymentIntent.update(
      { status: 'succeeded', completedAt: new Date() },
      { where: { stripePaymentIntentId: paymentIntent.id } }
    );
    
    // Credit tokens to user account
    await tokenTrackingService.addTokens(userId, tokensToCredit, paymentIntent.id);
    
    logger.info(`Successfully credited ${tokensToCredit} tokens to user ${userId}`);
  }
  
  private async handleFailedPayment(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    const userId = paymentIntent.metadata.user_id;
    
    await PaymentIntent.update(
      { status: 'failed' },
      { where: { stripePaymentIntentId: paymentIntent.id } }
    );
    
    // Notify user of payment failure
    io.to(`user_${userId}`).emit('paymentFailed', {
      paymentIntentId: paymentIntent.id,
      message: 'Payment failed. Please try again.'
    });
    
    logger.warn(`Payment failed for user ${userId}, payment intent ${paymentIntent.id}`);
  }
}
```

---

## 6. Frontend Integration Design

### Payment Modal Component

**React Component for Token Purchases:**
```typescript
// src/components/payment-modal.tsx
import React, { useState, useEffect } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';

const stripePromise = loadStripe(process.env.REACT_APP_STRIPE_PUBLISHABLE_KEY!);

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  suggestedTokens?: number;
  currentBalance: number;
  trialTokens: number;
}

export function PaymentModal({ 
  isOpen, 
  onClose, 
  suggestedTokens = 50000,
  currentBalance,
  trialTokens 
}: PaymentModalProps) {
  const [selectedPlan, setSelectedPlan] = useState<'starter' | 'pro' | 'business'>('starter');
  const [paymentIntent, setPaymentIntent] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  
  const plans = {
    starter: { tokens: 50000, price: 10, pricePerToken: 0.0002 },
    pro: { tokens: 150000, price: 25, pricePerToken: 0.00017 },
    business: { tokens: 350000, price: 50, pricePerToken: 0.00014 }
  };
  
  const createPaymentIntent = async (tokenAmount: number) => {
    try {
      const response = await fetch('/api/billing/create-payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ tokens: tokenAmount })
      });
      
      if (!response.ok) throw new Error('Failed to create payment intent');
      
      const { clientSecret } = await response.json();
      setPaymentIntent(clientSecret);
    } catch (error) {
      console.error('Error creating payment intent:', error);
    }
  };
  
  useEffect(() => {
    if (isOpen && selectedPlan) {
      createPaymentIntent(plans[selectedPlan].tokens);
    }
  }, [isOpen, selectedPlan]);
  
  return (
    <Dialog open={isOpen} onClose={onClose} className="payment-modal">
      <div className="p-6 max-w-md mx-auto">
        <h2 className="text-xl font-semibold mb-4">Purchase Tokens</h2>
        
        {/* Current Balance Display */}
        <div className="mb-6 p-4 bg-gray-50 rounded-lg">
          <div className="flex justify-between text-sm">
            <span>Paid Balance:</span>
            <span className="font-semibold">{currentBalance.toLocaleString()} tokens</span>
          </div>
          <div className="flex justify-between text-sm">
            <span>Trial Balance:</span>
            <span className="font-semibold">{trialTokens.toLocaleString()} tokens</span>
          </div>
        </div>
        
        {/* Plan Selection */}
        <div className="mb-6">
          <h3 className="font-medium mb-3">Select a plan:</h3>
          {Object.entries(plans).map(([key, plan]) => (
            <label key={key} className="flex items-center p-3 border rounded-lg mb-2 cursor-pointer hover:bg-gray-50">
              <input
                type="radio"
                name="plan"
                value={key}
                checked={selectedPlan === key}
                onChange={(e) => setSelectedPlan(e.target.value as any)}
                className="mr-3"
              />
              <div className="flex-1">
                <div className="font-medium capitalize">{key}</div>
                <div className="text-sm text-gray-600">
                  {plan.tokens.toLocaleString()} tokens - ${plan.price}
                </div>
                <div className="text-xs text-gray-500">
                  ${plan.pricePerToken.toFixed(6)} per token
                </div>
              </div>
              {key === 'pro' && <span className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded">15% savings</span>}
              {key === 'business' && <span className="text-xs bg-green-100 text-green-800 px-2 py-1 rounded">30% savings</span>}
            </label>
          ))}
        </div>
        
        {/* Payment Form */}
        {paymentIntent && (
          <Elements stripe={stripePromise} options={{ clientSecret: paymentIntent }}>
            <PaymentForm 
              onSuccess={() => {
                onClose();
                // Refresh balance in parent component
              }}
              onError={(error) => console.error('Payment error:', error)}
              isProcessing={isProcessing}
              setIsProcessing={setIsProcessing}
            />
          </Elements>
        )}
        
        <div className="mt-6 flex justify-end space-x-3">
          <button
            onClick={onClose}
            className="px-4 py-2 text-gray-600 hover:text-gray-800"
            disabled={isProcessing}
          >
            Cancel
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function PaymentForm({ onSuccess, onError, isProcessing, setIsProcessing }) {
  const stripe = useStripe();
  const elements = useElements();
  
  const handleSubmit = async (event) => {
    event.preventDefault();
    
    if (!stripe || !elements) return;
    
    setIsProcessing(true);
    
    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/dashboard?payment=success`,
      },
    });
    
    if (error) {
      onError(error);
    } else {
      onSuccess();
    }
    
    setIsProcessing(false);
  };
  
  return (
    <form onSubmit={handleSubmit}>
      <PaymentElement />
      <button
        type="submit"
        disabled={!stripe || isProcessing}
        className="w-full mt-4 py-2 px-4 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
      >
        {isProcessing ? 'Processing...' : 'Complete Payment'}
      </button>
    </form>
  );
}
```

### Balance Display Component

**Real-time Token Balance Display:**
```typescript
// src/components/token-balance.tsx
import React, { useState, useEffect } from 'react';
import { useWebSocket } from '../contexts/WebSocketContext';

interface TokenBalanceProps {
  userId: string;
  onLowBalance?: (balance: number) => void;
}

export function TokenBalance({ userId, onLowBalance }: TokenBalanceProps) {
  const [balance, setBalance] = useState({ paid: 0, trial: 0 });
  const [isLow, setIsLow] = useState(false);
  const { socket } = useWebSocket();
  
  useEffect(() => {
    // Fetch initial balance
    fetchBalance();
    
    // Subscribe to balance updates
    if (socket) {
      socket.on('balanceUpdate', handleBalanceUpdate);
      return () => socket.off('balanceUpdate');
    }
  }, [socket, userId]);
  
  const fetchBalance = async () => {
    try {
      const response = await fetch('/api/billing/balance', {
        credentials: 'include'
      });
      const data = await response.json();
      setBalance({ paid: data.tokenBalance, trial: data.trialTokensRemaining });
      checkLowBalance(data.tokenBalance + data.trialTokensRemaining);
    } catch (error) {
      console.error('Error fetching balance:', error);
    }
  };
  
  const handleBalanceUpdate = (data: any) => {
    setBalance({ paid: data.tokenBalance, trial: data.trialTokensRemaining });
    checkLowBalance(data.tokenBalance + data.trialTokensRemaining);
  };
  
  const checkLowBalance = (totalBalance: number) => {
    const lowThreshold = 1000; // Alert when under 1000 tokens
    const newIsLow = totalBalance < lowThreshold;
    
    if (newIsLow && !isLow && onLowBalance) {
      onLowBalance(totalBalance);
    }
    
    setIsLow(newIsLow);
  };
  
  const totalTokens = balance.paid + balance.trial;
  
  return (
    <div className={`token-balance ${isLow ? 'low' : ''}`}>
      <div className="flex items-center space-x-2">
        <div className="flex flex-col text-sm">
          <span className="font-medium">
            {totalTokens.toLocaleString()} tokens
          </span>
          {balance.trial > 0 && (
            <span className="text-xs text-gray-500">
              ({balance.trial.toLocaleString()} trial)
            </span>
          )}
        </div>
        
        {isLow && (
          <div className="flex items-center text-amber-600 text-xs">
            <svg className="w-4 h-4 mr-1" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
            Low balance
          </div>
        )}
      </div>
    </div>
  );
}
```

---

## 7. Security and Compliance Considerations

### PCI Compliance Strategy

**Stripe Handles PCI Compliance:**
- All payment card data processed exclusively by Stripe
- No card information stored in our application
- Stripe Elements library ensures secure card data collection
- Stripe's PCI DSS Level 1 certification covers our processing

**Security Implementation:**
```typescript
// Webhook signature verification
const verifyWebhookSignature = (payload: string, signature: string): boolean => {
  try {
    stripe.webhooks.constructEvent(payload, signature, process.env.STRIPE_WEBHOOK_SECRET!);
    return true;
  } catch (error) {
    logger.error('Webhook signature verification failed:', error);
    return false;
  }
};

// Environment variable protection
const requiredEnvVars = [
  'STRIPE_SECRET_KEY',
  'STRIPE_PUBLISHABLE_KEY', 
  'STRIPE_WEBHOOK_SECRET'
];

requiredEnvVars.forEach(varName => {
  if (!process.env[varName]) {
    throw new Error(`Missing required environment variable: ${varName}`);
  }
});
```

### Data Protection Measures

**User Data Security:**
- All payment-related data encrypted at rest in PostgreSQL
- Stripe customer IDs stored instead of payment methods
- Token transactions logged for audit trails
- PII minimization in payment metadata

**Access Control:**
- All billing operations require authenticated user context
- Users can only access their own payment and usage data
- Admin-only endpoints for system-wide billing analytics
- Role-based access control integration with existing Auth0 system

---

## 8. Free Trial Implementation Strategy

### Trial Management Service

```typescript
// src/services/billing/trialService.ts
export class TrialService {
  async initializeTrial(userId: string): Promise<void> {
    const trialExpiry = new Date();
    trialExpiry.setDate(trialExpiry.getDate() + 7); // 7-day trial
    
    await User.update({
      trialTokensRemaining: 10000,
      trialExpiresAt: trialExpiry,
      subscriptionStatus: 'trial'
    }, { where: { id: userId } });
    
    logger.info(`Trial initialized for user ${userId}: 10000 tokens, expires ${trialExpiry}`);
  }
  
  async checkTrialStatus(userId: string): Promise<TrialStatus> {
    const user = await User.findByPk(userId);
    if (!user) throw new Error('User not found');
    
    const now = new Date();
    
    if (user.trialExpiresAt && now > user.trialExpiresAt) {
      await this.expireTrial(userId);
      return { 
        isActive: false, 
        reason: 'expired',
        expiredAt: user.trialExpiresAt
      };
    }
    
    if (user.trialTokensRemaining <= 0) {
      await this.expireTrial(userId);
      return { 
        isActive: false, 
        reason: 'tokens_exhausted',
        tokensUsed: 10000
      };
    }
    
    const daysRemaining = Math.ceil(
      (user.trialExpiresAt!.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
    );
    
    return { 
      isActive: true, 
      tokensRemaining: user.trialTokensRemaining,
      daysRemaining
    };
  }
  
  private async expireTrial(userId: string): Promise<void> {
    await User.update({
      subscriptionStatus: 'trial_expired'
    }, { where: { id: userId } });
    
    // Notify user of trial expiration
    io.to(`user_${userId}`).emit('trialExpired', {
      message: 'Your free trial has ended. Purchase tokens to continue.',
      minimumPurchase: 10 // $10 minimum
    });
  }
  
  async getTrialAnalytics(): Promise<TrialAnalytics> {
    const [activeTrials, expiredTrials, convertedUsers] = await Promise.all([
      User.count({ where: { subscriptionStatus: 'trial' } }),
      User.count({ where: { subscriptionStatus: 'trial_expired' } }),
      User.count({ where: { subscriptionStatus: 'active', tokenBalance: { [Op.gt]: 0 } } })
    ]);
    
    const conversionRate = expiredTrials > 0 ? (convertedUsers / expiredTrials) * 100 : 0;
    
    return {
      activeTrials,
      expiredTrials,
      convertedUsers,
      conversionRate: Math.round(conversionRate * 100) / 100
    };
  }
}
```

### Trial Experience Optimization

**Onboarding Flow:**
1. User signs up and immediately receives 10,000 trial tokens
2. Clear visibility of trial status in dashboard
3. Progressive disclosure of premium features
4. Gentle reminders as trial progresses
5. Smooth conversion flow when trial expires

**Trial to Paid Conversion Strategies:**
- Smart timing of upgrade prompts (not immediately, not too late)
- Usage-based recommendations ("Based on your usage, Pro plan offers best value")
- Limited-time conversion bonuses
- Seamless payment flow with minimal friction

---

## 9. Implementation Timeline and Resource Requirements

### Phase 1: Foundation (Weeks 1-3)
**Deliverables:**
- [ ] Database schema updates and migrations
- [ ] Stripe account setup and API integration
- [ ] Basic token tracking service implementation
- [ ] Webhook endpoint for payment processing

**Resources Required:**
- 1 Senior Backend Developer
- 1 DevOps Engineer (for infrastructure updates)
- Database migration planning and execution

**Key Milestones:**
- Week 1: Database design and Stripe integration
- Week 2: Token tracking service development
- Week 3: Payment webhook implementation and testing

### Phase 2: Core Billing Features (Weeks 4-6)
**Deliverables:**
- [ ] Payment intent creation API
- [ ] Token consumption integration in chat service  
- [ ] Trial management system
- [ ] Basic frontend payment components

**Resources Required:**
- 1 Senior Backend Developer
- 1 Frontend Developer
- 1 QA Engineer for payment flow testing

**Key Milestones:**
- Week 4: Payment processing API completion
- Week 5: Chat service integration
- Week 6: Frontend payment modal and balance display

### Phase 3: Enhanced User Experience (Weeks 7-8)
**Deliverables:**
- [ ] Real-time balance updates via WebSocket
- [ ] Payment failure handling and retry logic
- [ ] Quick payment flows for token top-ups
- [ ] Comprehensive error handling and user messaging

**Resources Required:**
- 1 Full-stack Developer
- 1 UX Designer for payment flow optimization
- Continued QA support

**Key Milestones:**
- Week 7: Real-time features and error handling
- Week 8: User experience refinements and testing

### Phase 4: Production Deployment (Weeks 9-10)
**Deliverables:**
- [ ] Production Stripe account configuration
- [ ] Kubernetes deployment updates
- [ ] Monitoring and alerting setup
- [ ] Load testing and security audit

**Resources Required:**
- 1 DevOps Engineer
- 1 Security Specialist
- 1 Site Reliability Engineer

**Key Milestones:**
- Week 9: Production environment setup
- Week 10: Go-live and monitoring

---

## 10. Risk Assessment and Mitigation Strategies

### Technical Risks

**Risk: Payment Processing Failures**
- **Impact:** High - Revenue loss, user frustration
- **Probability:** Medium
- **Mitigation:** 
  - Implement comprehensive error handling and retry logic
  - Multiple payment method support (cards, digital wallets)
  - Graceful degradation with temporary credit system
  - 24/7 monitoring with immediate alerts

**Risk: Token Balance Synchronization Issues**
- **Impact:** High - Incorrect billing, user complaints
- **Probability:** Medium  
- **Mitigation:**
  - Database transactions for all token operations
  - Reconciliation processes for audit trails
  - Real-time balance validation before chat processing
  - Automated testing of balance scenarios

**Risk: Integration Complexity with Existing Services**
- **Impact:** Medium - Development delays, system instability
- **Probability:** Medium
- **Mitigation:**
  - Phased rollout with feature flags
  - Comprehensive integration testing
  - Backward compatibility maintenance
  - Rollback procedures for each phase

### Business Risks

**Risk: Lower Than Expected Conversion Rates**
- **Impact:** High - Revenue targets not met
- **Probability:** Medium
- **Mitigation:**
  - A/B testing of trial lengths and token amounts
  - User behavior analytics and conversion optimization
  - Flexible pricing strategy adjustments
  - Alternative monetization models (subscriptions, usage tiers)

**Risk: High Customer Acquisition Costs**
- **Impact:** Medium - Reduced profitability
- **Probability:** Medium
- **Mitigation:**
  - Optimize trial experience for higher conversion
  - Implement referral programs
  - Focus on organic growth through product quality
  - Monitor unit economics closely

### Compliance and Security Risks

**Risk: Payment Data Security Breach**
- **Impact:** Critical - Legal liability, reputation damage
- **Probability:** Low (with Stripe)
- **Mitigation:**
  - Stripe handles all payment data processing
  - Regular security audits and penetration testing
  - Incident response procedures
  - Cyber insurance coverage

**Risk: Regulatory Compliance Issues**
- **Impact:** High - Legal penalties, operational restrictions
- **Probability:** Low
- **Mitigation:**
  - Regular compliance reviews
  - Legal counsel consultation for international expansion
  - Documentation of all payment processing procedures
  - Staff training on compliance requirements

---

## 11. Success Metrics and KPIs

### Financial Metrics

**Revenue Metrics:**
- Monthly Recurring Revenue (MRR)
- Average Revenue Per User (ARPU)
- Customer Lifetime Value (CLV)
- Revenue Growth Rate (month-over-month)

**Targets for Year 1:**
- MRR: $2,500 by month 6, $10,000 by month 12
- ARPU: $25-30 per month
- CLV: $300-500 per customer
- Growth Rate: 15-20% monthly

### User Engagement Metrics

**Trial Performance:**
- Trial-to-paid conversion rate (target: 15-20%)
- Average trial token consumption
- Time to first meaningful interaction
- Trial abandonment points

**Usage Metrics:**
- Tokens consumed per user per month
- Chat session frequency and duration
- Feature adoption rates
- User retention (30-day, 90-day)

### Operational Metrics

**Payment Processing:**
- Payment success rate (target: >98%)
- Average payment processing time
- Payment failure resolution time
- Customer support tickets related to billing

**System Performance:**
- Token balance update latency
- API response times for billing endpoints
- Payment webhook processing reliability
- System uptime during payment operations

### Key Performance Indicators (KPIs)

**Primary KPIs:**
1. **Monthly Recurring Revenue:** $2,500 by month 6
2. **Trial Conversion Rate:** 15% minimum
3. **Customer Churn Rate:** <5% monthly
4. **Payment Success Rate:** >98%

**Secondary KPIs:**
1. **Token Utilization Rate:** Average usage vs. purchased
2. **Support Ticket Volume:** Billing-related issues <2% of total
3. **User Satisfaction Score:** Payment experience >4.5/5
4. **Revenue per Chat Session:** Optimization target

---

## 12. Conclusion and Next Steps

### Strategic Recommendation

The proposed token-based payment system represents a strategic opportunity to monetize the YouTube Video Transcription Service while providing clear value to users. The combination of Stripe's robust payment infrastructure and our existing microservice architecture creates a foundation for scalable, reliable billing operations.

**Key Success Factors:**
1. **Seamless Integration:** Leveraging existing authentication and database infrastructure
2. **User Experience:** Minimal friction in payment flows with real-time balance tracking
3. **Technical Reliability:** Robust error handling and webhook processing
4. **Financial Sustainability:** Clear path to profitability with attractive unit economics

### Immediate Action Items

**For Stakeholder Approval:**
1. Review and approve the technical architecture approach
2. Confirm pricing strategy and trial structure
3. Allocate development resources for 10-week implementation
4. Approve budget for Stripe setup and operational costs

**Pre-Development Tasks:**
1. Set up production Stripe account
2. Define detailed user stories and acceptance criteria
3. Create comprehensive test plans for payment flows
4. Establish monitoring and alerting requirements

### Long-term Vision

This payment system foundation enables future monetization opportunities:
- **Enterprise Features:** Advanced analytics, custom integrations
- **API Access:** Paid API tiers for developers
- **White-label Solutions:** Branded versions for other organizations
- **Premium AI Models:** Access to advanced language models

The token-based approach provides flexibility to adapt pricing as the platform evolves and user behavior patterns emerge.

### Financial Projection Summary

**Break-even Timeline:** 3-4 months post-launch
**ROI Timeline:** 6-8 months positive ROI
**Year 1 Revenue Target:** $120,000-150,000
**Implementation Cost:** ~$40,000 (development resources)
**Ongoing Operational Cost:** ~$425/month

This proposal provides a comprehensive foundation for stakeholder decision-making and subsequent development planning. The recommended approach balances technical feasibility, user experience, and business objectives while maintaining the flexibility to evolve with user needs and market conditions.