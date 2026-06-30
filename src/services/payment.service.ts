import axios from "axios";
import crypto from "crypto";

const {
    MOMO_ACCESS_KEY,
    MOMO_SECRET_KEY,
    MOMO_PARTNER_CODE,
    MOMO_REDIRECT_URL,
    MOMO_IPN_URL,
} = process.env;

export default {
    createMomoPayment: async ({
        total,
        orderInfo,
    }: {
        total: number;
        orderInfo: string;
    }) => {
        const requestId = `${Date.now()}`;
        const orderId = `${Date.now()}`;

        const rawSignature =
            `accessKey=${MOMO_ACCESS_KEY}` +
            `&amount=${Math.round(total)}` +
            `&extraData=` +
            `&ipnUrl=${MOMO_IPN_URL}` +
            `&orderId=${orderId}` +
            `&orderInfo=${orderInfo}` +
            `&partnerCode=${MOMO_PARTNER_CODE}` +
            `&redirectUrl=${MOMO_REDIRECT_URL}` +
            `&requestId=${requestId}` +
            `&requestType=captureWallet`;

        const signature = crypto
            .createHmac("sha256", MOMO_SECRET_KEY as string)
            .update(rawSignature)
            .digest("hex");

        const body = {
            partnerCode: MOMO_PARTNER_CODE,
            accessKey: MOMO_ACCESS_KEY,
            requestId,
            amount: Math.round(total).toString(),
            orderId,
            orderInfo,
            redirectUrl: MOMO_REDIRECT_URL,
            ipnUrl: MOMO_IPN_URL,
            lang: "en",
            requestType: "captureWallet",
            autoCapture: true,
            extraData: "",
            signature,
        };

        const response = await axios.post(
            "https://test-payment.momo.vn/v2/gateway/api/create",
            body,
            {
                headers: {
                    "Content-Type": "application/json",
                },
            }
        );

        return response.data;
    },
};

