import { Router } from "express";
import paymentController from "../controllers/payment.controller";

const router = Router();

router.post("/momo", paymentController.createMomoPayment);

router.post("/momo/ipn", paymentController.momoIPN);

export default router;

