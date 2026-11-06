import { Router } from "express";
import { checkoutUnavailable } from "./checkout.route";
const router = Router();
// Retired sandbox scaffold: no client-priced charge or unverified IPN acceptance.
router.post("/momo", checkoutUnavailable);
router.post("/momo/ipn", checkoutUnavailable);
export default router;
