import { Request, Response } from "express";
import paymentService from "../services/payment.service";

export default {
    createMomoPayment: async (req: Request, res: Response) => {
        try {
            const { items, customer, total } = req.body;

            if (!items || !items.length) {
                res.status(400).json({
                    message: "Cart is empty",
                });
                return;
            }

            const orderInfo = `LAH Store - ${customer.email}`;

            const momoResponse =
                await paymentService.createMomoPayment({
                    total,
                    orderInfo,
                });

            res.status(200).json({
                payUrl: momoResponse.payUrl,
            });
        } catch (error) {
            console.error(error);

            res.status(500).json({
                message: "Payment initialization failed",
            });
        }
    },

    momoIPN: async (req: Request, res: Response) => {
        console.log("MoMo IPN:", req.body);

        res.status(200).json({
            message: "received",
        });
    },
};

