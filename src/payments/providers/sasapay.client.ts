import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import { CircuitBreaker } from '../../common/circuit-breaker/circuit-breaker';
import { AppConfig } from '../../config/configuration';

export interface StkPushRequest {
  merchantRequestId: string; // our correlation id
  msisdn: string; // E.164 payer number
  amountCents: number;
  accountReference: string;
  callbackUrl: string;
}

export interface StkPushResponse {
  checkoutRequestId: string;
  responseCode: string;
  detail: string;
}

/**
 * SasaPay collections client (OAuth2 client-credentials + C2B STK push).
 *
 * Tokens are cached until ~60s before expiry. The outbound call is wrapped in a circuit
 * breaker so a flapping gateway opens the circuit instead of piling up timeouts across
 * the payments pipeline. This is the seam where ChoiceBank/secondary-gateway failover
 * would hang.
 */
@Injectable()
export class SasaPayClient {
  private readonly logger = new Logger(SasaPayClient.name);
  private readonly http: AxiosInstance;
  private readonly cfg: AppConfig['sasapay'];
  private token?: { value: string; expiresAt: number };
  private readonly breaker = new CircuitBreaker({
    name: 'sasapay',
    failureThreshold: 5,
    resetTimeoutMs: 30_000,
  });

  constructor(config: ConfigService) {
    this.cfg = config.get<AppConfig['sasapay']>('sasapay')!;
    this.http = axios.create({ baseURL: this.cfg.baseUrl, timeout: 15_000 });
  }

  get breakerState(): string {
    return this.breaker.currentState;
  }

  private async getToken(): Promise<string> {
    if (this.token && this.token.expiresAt - Date.now() > 60_000) {
      return this.token.value;
    }
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString('base64');
    const { data } = await this.http.get('/auth/token/?grant_type=client_credentials', {
      headers: { Authorization: `Basic ${basic}` },
    });
    const ttlMs = (Number(data.expires_in ?? 1799) || 1799) * 1000;
    this.token = { value: data.access_token, expiresAt: Date.now() + ttlMs };
    return this.token.value;
  }

  async stkPush(req: StkPushRequest): Promise<StkPushResponse> {
    return this.breaker.execute(async () => {
      const token = await this.getToken();
      const { data } = await this.http.post(
        '/payments/request-payment/',
        {
          MerchantCode: this.cfg.merchantCode,
          NetworkCode: '63902', // SasaPay routes the operator; M-Pesa here
          PhoneNumber: req.msisdn,
          TransactionDesc: req.accountReference,
          AccountReference: req.accountReference,
          // SasaPay expects major units; we hold minor units internally.
          Amount: (req.amountCents / 100).toFixed(2),
          CallBackURL: req.callbackUrl,
          // Our own id flows out and comes back on the IPN for correlation.
          MerchantRequestID: req.merchantRequestId,
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      return {
        checkoutRequestId: data.CheckoutRequestID ?? data.checkoutRequestId ?? '',
        responseCode: String(data.ResponseCode ?? data.responseCode ?? ''),
        detail: data.detail ?? data.CustomerMessage ?? 'STK push dispatched',
      };
    });
  }
}
