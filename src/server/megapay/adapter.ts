// MegaPay adapter for STK Push initiation, transaction status verification,
// and webhook processing. All credentials are passed per-call; nothing is
// stored in this module.

export interface MegaPayCredentials {
  apiKey: string
  email: string
}

export interface StkPushResult {
  success: boolean
  transactionRequestId: string | null
  message: string
  raw: unknown
}

export interface TransactionStatusResult {
  resultCode: string | null
  resultDesc: string | null
  transactionId: string | null
  transactionStatus: string | null
  transactionCode: string | null
  transactionReceipt: string | null
  transactionAmount: string | null
  msisdn: string | null
  transactionDate: string | null
  transactionReference: string | null
  raw: unknown
}

const MEGAPAY_BASE = 'https://megapay.co.ke/backend/v1'

export async function initiateStkPush(
  credentials: MegaPayCredentials,
  amount: number,
  msisdn: string,
  reference: string,
): Promise<StkPushResult> {
  const phone = msisdn.startsWith('0') ? '254' + msisdn.slice(1) : msisdn
  const body = {
    api_key: credentials.apiKey,
    email: credentials.email,
    amount,
    msisdn: phone,
    reference,
  }

  const res = await fetch(`${MEGAPAY_BASE}/initiatestk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!data) {
    return { success: false, transactionRequestId: null, message: 'No response from MegaPay.', raw: null }
  }

  const success = data.success === '200' || data.success === 200
  const requestId = typeof data.transaction_request_id === 'string' ? data.transaction_request_id : null
  const message = typeof data.massage === 'string' ? data.massage : (typeof data.message === 'string' ? data.message : 'Unknown response.')

  return { success, transactionRequestId: requestId, message, raw: data }
}

export async function checkTransactionStatus(
  credentials: MegaPayCredentials,
  transactionRequestId: string,
): Promise<TransactionStatusResult> {
  const body = {
    api_key: credentials.apiKey,
    email: credentials.email,
    transaction_request_id: transactionRequestId,
  }

  const res = await fetch(`${MEGAPAY_BASE}/transactionstatus`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!data) {
    return {
      resultCode: null, resultDesc: null, transactionId: null, transactionStatus: null,
      transactionCode: null, transactionReceipt: null, transactionAmount: null,
      msisdn: null, transactionDate: null, transactionReference: null, raw: null,
    }
  }

  return {
    resultCode: data.ResultCode != null ? String(data.ResultCode) : null,
    resultDesc: typeof data.ResultDesc === 'string' ? data.ResultDesc : null,
    transactionId: typeof data.TransactionID === 'string' ? data.TransactionID : null,
    transactionStatus: typeof data.TransactionStatus === 'string' ? data.TransactionStatus : null,
    transactionCode: typeof data.TransactionCode === 'string' ? data.TransactionCode : null,
    transactionReceipt: typeof data.TransactionReceipt === 'string' ? data.TransactionReceipt : null,
    transactionAmount: data.TransactionAmount != null ? String(data.TransactionAmount) : null,
    msisdn: typeof data.Msisdn === 'string' ? data.Msisdn : null,
    transactionDate: typeof data.TransactionDate === 'string' ? data.TransactionDate : null,
    transactionReference: typeof data.TransactionReference === 'string' ? data.TransactionReference : null,
    raw: data,
  }
}

export interface WebhookPayload {
  ResponseCode: string | number
  ResponseDescription?: string
  MerchantRequestID?: string
  CheckoutRequestID?: string
  TransactionID?: string
  TransactionAmount?: string | number
  TransactionReceipt?: string
  TransactionDate?: string
  TransactionReference?: string
  Msisdn?: string
}

export function parseWebhookPayload(body: unknown): WebhookPayload | null {
  if (!body || typeof body !== 'object') return null
  const data = body as Record<string, unknown>
  if (data.ResponseCode === undefined && data.TransactionID === undefined) return null
  return {
    ResponseCode: data.ResponseCode as string | number,
    ResponseDescription: typeof data.ResponseDescription === 'string' ? data.ResponseDescription : undefined,
    MerchantRequestID: typeof data.MerchantRequestID === 'string' ? data.MerchantRequestID : undefined,
    CheckoutRequestID: typeof data.CheckoutRequestID === 'string' ? data.CheckoutRequestID : undefined,
    TransactionID: typeof data.TransactionID === 'string' ? data.TransactionID : undefined,
    TransactionAmount: data.TransactionAmount as string | number | undefined,
    TransactionReceipt: typeof data.TransactionReceipt === 'string' ? data.TransactionReceipt : undefined,
    TransactionDate: typeof data.TransactionDate === 'string' ? data.TransactionDate : undefined,
    TransactionReference: typeof data.TransactionReference === 'string' ? data.TransactionReference : undefined,
    Msisdn: typeof data.Msisdn === 'string' ? data.Msisdn : undefined,
  }
}
