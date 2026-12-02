/** F2b: isolated monetary contract. Amounts are integer minor units.
 * Not wired to any endpoint or persistence. */
export interface TransferAmounts {
  total: number
  paid: number
  delivered: number
  transferred: number
}
export function calculateFiadoTransfer(input: TransferAmounts) {
  const { total, paid, delivered, transferred } = input
  if (![total, paid, delivered, transferred].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('INVALID_MONETARY_AMOUNT')
  }
  if (delivered > total || paid > total || transferred > Math.max(0, delivered - paid)) {
    throw new Error('INVALID_TRANSFER_BALANCE')
  }
  if (transferred !== 0) throw new Error('TRANSFER_ALREADY_EXISTS')
  const amount = Math.max(0, delivered - paid)
  if (amount === 0) throw new Error('NO_EXIGIBLE_BALANCE')
  return { amount, totalPaid: paid, transferred: amount, saldo: total - paid - amount }
}
