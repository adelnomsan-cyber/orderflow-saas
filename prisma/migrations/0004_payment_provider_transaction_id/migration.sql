-- The provider's transaction id, learned from a verified callback.
--
-- Paymob refunds are addressed by transaction id, not by the order the intention created, and
-- the transaction only exists after the customer pays. Keeping it on the payment row means a
-- refund still works after the process that received the callback has gone.

ALTER TABLE "payments" ADD COLUMN "provider_transaction_id" TEXT;
