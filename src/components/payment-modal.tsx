import React, { useState, useEffect } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { loadStripe, Stripe, StripeElements } from '@stripe/stripe-js';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import clsx from 'clsx';
import { Button } from './button';
import { Badge } from './badge';
import { TokenBalance } from './token-balance';
import { PricingPlansCompact } from './pricing-plans';

// Initialize Stripe - Get publishable key from API
let stripePromise: Promise<Stripe | null> | null = null;

const getStripePromise = async (): Promise<Stripe | null> => {
  if (!stripePromise) {
    try {
      const response = await fetch('/api/billing/config', {
        credentials: 'include',
      });
      
      if (!response.ok) {
        throw new Error('Failed to get Stripe configuration');
      }
      
      const data = await response.json();
      stripePromise = loadStripe(data.publishableKey);
    } catch (error) {
      console.error('Error loading Stripe configuration:', error);
      // Fallback to empty promise to prevent crashes
      stripePromise = Promise.resolve(null);
    }
  }
  
  return stripePromise;
};

interface PricingPlan {
  id: string;
  name: string;
  price: number;
  priceCents: number;
  tokens: number;
  pricePerToken: number;
  savings: number;
}

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  suggestedTokens?: number;
  currentBalance?: number;
  trialTokens?: number;
}

export function PaymentModal({
  isOpen,
  onClose,
  onSuccess,
  suggestedTokens = 50000,
  currentBalance = 0,
  trialTokens = 0
}: PaymentModalProps) {
  const [selectedPlan, setSelectedPlan] = useState<PricingPlan | null>(null);
  const [clientSecret, setClientSecret] = useState<string>('');
  const [step, setStep] = useState<'plans' | 'payment'>('plans');
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [stripe, setStripe] = useState<Stripe | null>(null);

  // Reset state when modal opens/closes and initialize Stripe
  useEffect(() => {
    if (isOpen) {
      setStep('plans');
      setSelectedPlan(null);
      setClientSecret('');
      setError('');
      
      // Initialize Stripe
      getStripePromise().then(stripeInstance => {
        setStripe(stripeInstance);
      }).catch(err => {
        console.error('Failed to initialize Stripe:', err);
        setError('Failed to initialize payment system. Please refresh and try again.');
      });
    }
  }, [isOpen]);

  const handlePlanSelect = async (plan: PricingPlan) => {
    setSelectedPlan(plan);
    setLoading(true);
    setError('');

    try {
      // Create payment intent
      const response = await fetch('/api/billing/create-payment-intent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ tokens: plan.tokens }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Failed to create payment intent');
      }

      const data = await response.json();
      setClientSecret(data.data.clientSecret);
      setStep('payment');
    } catch (err: any) {
      console.error('Error creating payment intent:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setStep('plans');
    setSelectedPlan(null);
    setClientSecret('');
    setError('');
    onClose();
  };

  const handlePaymentSuccess = () => {
    handleClose();
    onSuccess?.();
  };

  return (
    <Dialog open={isOpen} onClose={handleClose} className="relative z-50">
      <div className="fixed inset-0 bg-black/30" aria-hidden="true" />
      
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel className="w-full max-w-4xl max-h-[90vh] overflow-y-auto bg-white dark:bg-gray-900 rounded-xl shadow-xl">
          {/* Header */}
          <div className="sticky top-0 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 px-6 py-4">
            <div className="flex items-center justify-between">
              <div>
                <DialogTitle className="text-lg font-semibold text-gray-900 dark:text-white">
                  {step === 'plans' ? 'Purchase Tokens' : 'Complete Payment'}
                </DialogTitle>
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                  {step === 'plans' 
                    ? 'Choose a token package that fits your needs'
                    : `Purchasing ${selectedPlan?.tokens.toLocaleString()} tokens for $${selectedPlan?.price}`
                  }
                </p>
              </div>
              
              <button
                onClick={handleClose}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="p-6">
            {/* Current Balance Display */}
            <div className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
              <h3 className="text-sm font-medium text-gray-900 dark:text-white mb-2">
                Current Balance
              </h3>
              <TokenBalance 
                balance={currentBalance}
                showAddButton={false}
                className="justify-start"
              />
            </div>

            {/* Error Display */}
            {error && (
              <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg">
                <div className="flex items-center">
                  <svg className="w-5 h-5 text-red-400 mr-2" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                  </svg>
                  <p className="text-red-700">{error}</p>
                </div>
              </div>
            )}

            {/* Step Content */}
            {step === 'plans' ? (
              <div>
                <PricingPlansCompact
                  onSelectPlan={handlePlanSelect}
                  selectedPlanId={selectedPlan?.id}
                  currentBalance={currentBalance}
                />
                
                {loading && (
                  <div className="mt-6 text-center">
                    <div className="inline-flex items-center text-gray-600 dark:text-gray-400">
                      <svg className="animate-spin -ml-1 mr-3 h-5 w-5" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      Creating payment...
                    </div>
                  </div>
                )}
              </div>
            ) : (
              clientSecret && stripe && (
                <Elements 
                  stripe={stripe} 
                  options={{ 
                    clientSecret,
                    appearance: {
                      theme: 'stripe',
                      variables: {
                        colorPrimary: '#6366f1',
                        colorBackground: '#ffffff',
                        colorText: '#1f2937',
                        colorDanger: '#ef4444',
                        fontFamily: 'Inter, system-ui, sans-serif',
                        spacingUnit: '4px',
                        borderRadius: '8px',
                      }
                    }
                  }}
                >
                  <PaymentForm 
                    onSuccess={handlePaymentSuccess}
                    onError={setError}
                    onBack={() => setStep('plans')}
                    selectedPlan={selectedPlan}
                  />
                </Elements>
              )
            )}
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

interface PaymentFormProps {
  onSuccess: () => void;
  onError: (error: string) => void;
  onBack: () => void;
  selectedPlan: PricingPlan | null;
}

function PaymentForm({ onSuccess, onError, onBack, selectedPlan }: PaymentFormProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [processing, setProcessing] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!stripe || !elements) {
      onError('Stripe has not loaded yet. Please try again.');
      return;
    }

    setProcessing(true);
    onError(''); // Clear any previous errors

    try {
      const { error } = await stripe.confirmPayment({
        elements,
        confirmParams: {
          return_url: `${window.location.origin}/dashboard?payment=success`,
        },
      });

      if (error) {
        onError(error.message || 'An error occurred during payment processing.');
      } else {
        // Payment succeeded, handled by return_url
        onSuccess();
      }
    } catch (err: any) {
      onError('An unexpected error occurred. Please try again.');
    } finally {
      setProcessing(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Selected Plan Summary */}
      {selectedPlan && (
        <div className="p-4 bg-indigo-50 dark:bg-indigo-900/20 rounded-lg border border-indigo-200 dark:border-indigo-800">
          <div className="flex justify-between items-start">
            <div>
              <h4 className="font-semibold text-indigo-900 dark:text-indigo-100">
                {selectedPlan.name} Plan
              </h4>
              <p className="text-sm text-indigo-700 dark:text-indigo-300">
                {selectedPlan.tokens.toLocaleString()} tokens
              </p>
              {selectedPlan.savings > 0 && (
                <Badge color="green" className="mt-1">
                  {selectedPlan.savings}% savings
                </Badge>
              )}
            </div>
            <div className="text-right">
              <p className="text-2xl font-bold text-indigo-900 dark:text-indigo-100">
                ${selectedPlan.price}
              </p>
              <p className="text-sm text-indigo-700 dark:text-indigo-300">
                ${selectedPlan.pricePerToken.toFixed(6)} per token
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Payment Element */}
      <div className="space-y-4">
        <h4 className="font-medium text-gray-900 dark:text-white">
          Payment Information
        </h4>
        <PaymentElement />
      </div>

      {/* Security Notice */}
      <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center">
        <svg className="w-4 h-4 mr-1" fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" />
        </svg>
        Secured by Stripe. Your payment information is encrypted and secure.
      </div>

      {/* Action Buttons */}
      <div className="flex gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
        <Button
          type="button"
          color="zinc"
          onClick={onBack}
          disabled={processing}
          className="flex-1"
        >
          Back to Plans
        </Button>
        
        <Button
          type="submit"
          color="indigo"
          disabled={!stripe || processing}
          className="flex-1"
        >
          {processing ? (
            <div className="flex items-center justify-center">
              <svg className="animate-spin -ml-1 mr-2 h-4 w-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              Processing...
            </div>
          ) : (
            `Pay $${selectedPlan?.price}`
          )}
        </Button>
      </div>
    </form>
  );
}