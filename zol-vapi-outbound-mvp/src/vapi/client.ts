import axios, { AxiosInstance, AxiosError } from 'axios';
import { createLogger } from '../lib/logger.js';

const logger = createLogger('vapi-client');

/**
 * Vapi API Client
 * 
 * Typed wrapper for Vapi API calls including:
 * - createCall: Initiates outbound calls with template variables
 * - sendSms: Sends SMS fallback messages
 * 
 * Includes rate limiting awareness and retry logic for 429 errors.
 */

export interface CreateCallRequest {
  to: string; // E.164 format phone number
  from: string;
  assistant: string;
  templateVariables: {
    lead_id: string;
    name: string;
    preferred_car: string;
    price_range: string;
    preferred_time: string;
  };
  eventWebhook: string;
}

export interface CreateCallResponse {
  id: string;
  status: string;
  createdAt: string;
}

export interface SendSmsRequest {
  to: string;
  from: string;
  body: string;
}

export interface SendSmsResponse {
  id: string;
  status: string;
}

export interface VapiClientConfig {
  apiKey: string;
  baseUrl: string;
  phoneNumberId: string; // Vapi phone number ID (not the phone number itself)
  assistantId: string;
  webhookBaseUrl: string;
  fromNumber?: string; // Optional: for SMS fallback
}

export class VapiClient {
  private client: AxiosInstance;
  private config: VapiClientConfig;

  constructor(config: VapiClientConfig) {
    this.config = config;
    this.client = axios.create({
      baseURL: config.baseUrl,
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    });

    // Request interceptor for logging (without sensitive data)
    this.client.interceptors.request.use((request) => {
      logger.debug({
        method: request.method,
        url: request.url,
        // Don't log full body to avoid PII in logs
      }, 'Vapi API request');
      return request;
    });

    // Response interceptor for logging
    this.client.interceptors.response.use(
      (response) => {
        logger.debug({
          status: response.status,
          url: response.config.url,
        }, 'Vapi API response');
        return response;
      },
      (error: AxiosError) => {
        logger.error({
          status: error.response?.status,
          url: error.config?.url,
          message: error.message,
          responseData: error.response?.data,
        }, 'Vapi API error');
        throw error;
      }
    );
  }

  /**
   * Create an outbound call via Vapi API
   * 
   * Example payload sent to Vapi:
   * POST https://api.vapi.ai/call
   * {
   *   "assistantId": "assistant-id",
   *   "phoneNumberId": "phone-number-id",
   *   "customer": {
   *     "number": "+11231231234"
   *   },
   *   "assistantOverrides": {
   *     "variableValues": {
   *       "name": "John",
   *       "preferred_car": "Toyota Camry"
   *     }
   *   }
   * }
   */
  async createCall(params: {
    leadId: string;
    phone: string;
    name: string;
    preferredCar: string;
    priceRange: string;
    preferredTime: string;
  }): Promise<CreateCallResponse> {
    const dealerName = process.env.DEALER_NAME || 'ZOL Motors';
    
    const payload = {
      assistantId: this.config.assistantId,
      phoneNumberId: this.config.phoneNumberId,
      customer: {
        number: params.phone, // E.164 format
      },
      assistantOverrides: {
        variableValues: {
          name: params.name,
          preferred_car: params.preferredCar,
          price_range: params.priceRange,
          preferred_time: params.preferredTime,
          dealer_name: dealerName,
        },
        // Voicemail detection - detect voicemail and leave a message
        voicemailDetection: {
          provider: 'vapi',
        },
        // Message to leave on voicemail
        voicemailMessage: `Hi ${params.name}, this is ${dealerName} calling about the ${params.preferredCar} you were interested in. We'd love to help you find the perfect vehicle. Please call us back or reply to our follow-up email. Thank you!`,
        // Wait for user to speak first before AI starts talking (prevents voice on immediate decline)
        firstMessageMode: 'assistant-waits-for-user',
      },
    };

    logger.info({
      leadId: params.leadId,
      phone: params.phone.slice(0, -4) + '****', // Mask phone for logs
    }, 'Creating Vapi call');

    try {
      const response = await this.client.post<CreateCallResponse>('/call', payload);
      
      logger.info({
        leadId: params.leadId,
        callId: response.data.id,
        status: response.data.status,
      }, 'Vapi call created successfully');

      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        logger.warn({ leadId: params.leadId }, 'Rate limited by Vapi, will retry');
        throw new RateLimitError('Vapi rate limit exceeded');
      }
      throw error;
    }
  }

  /**
   * Send SMS via Vapi API (fallback for no-answer calls)
   * 
   * Template: "Hi {{name}}, we tried calling about the {{preferred_car}} you viewed. 
   * Reply or visit {{booking_link}} to schedule a test drive. - [DealerName]"
   */
  async sendSms(params: {
    to: string;
    name: string;
    preferredCar: string;
    bookingLink: string;
    dealerName: string;
  }): Promise<SendSmsResponse> {
    const body = `Hi ${params.name}, we tried calling about the ${params.preferredCar} you viewed. Reply or visit ${params.bookingLink} to schedule a test drive. - ${params.dealerName}`;

    const payload = {
      to: params.to,
      from: this.config.fromNumber || this.config.phoneNumberId,
      body,
    };

    logger.info({
      to: params.to.slice(0, -4) + '****',
    }, 'Sending SMS fallback');

    try {
      const response = await this.client.post<SendSmsResponse>('/sms', payload);
      
      logger.info({
        messageId: response.data.id,
        status: response.data.status,
      }, 'SMS sent successfully');

      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        logger.warn('Rate limited by Vapi SMS API');
        throw new RateLimitError('Vapi SMS rate limit exceeded');
      }
      throw error;
    }
  }
}

/**
 * Custom error for rate limiting - allows caller to handle retry logic
 */
export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitError';
  }
}

// Factory function to create client with config
export function createVapiClient(config: VapiClientConfig): VapiClient {
  return new VapiClient(config);
}
