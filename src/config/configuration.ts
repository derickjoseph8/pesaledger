export interface AppConfig {
  port: number;
  redisUrl: string;
  kafka: { brokers: string[]; clientId: string; groupId: string };
  sasapay: {
    baseUrl: string;
    clientId: string;
    clientSecret: string;
    merchantCode: string;
    ipnSecret: string;
    callbackUrl: string;
  };
}

export default (): AppConfig => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  kafka: {
    // Empty string → no brokers → service uses the in-memory event bus.
    brokers: (process.env.KAFKA_BROKERS ?? '')
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean),
    clientId: process.env.KAFKA_CLIENT_ID ?? 'pesaledger',
    groupId: process.env.KAFKA_GROUP_ID ?? 'pesaledger-workers',
  },
  sasapay: {
    baseUrl: process.env.SASAPAY_BASE_URL ?? 'https://sandbox.sasapay.app/api/v1',
    clientId: process.env.SASAPAY_CLIENT_ID ?? '',
    clientSecret: process.env.SASAPAY_CLIENT_SECRET ?? '',
    merchantCode: process.env.SASAPAY_MERCHANT_CODE ?? '600000',
    ipnSecret: process.env.SASAPAY_IPN_SECRET ?? '',
    callbackUrl: process.env.SASAPAY_CALLBACK_URL ?? '',
  },
});
