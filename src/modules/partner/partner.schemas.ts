import { z } from 'zod';

export const partnerPurchaseSchema = z.strictObject({
  buyerEmail: z.email(),
  cardNumber: z.string().regex(/^[0-9]{16}$/),
});

export type PartnerPurchaseRequest = z.infer<typeof partnerPurchaseSchema>;
