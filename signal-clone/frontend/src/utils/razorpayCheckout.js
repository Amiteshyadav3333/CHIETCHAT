export const getRazorpayUpiPrefill = user => {
    const prefill = {};
    if (user?.username) prefill.name = user.username;
    if (user?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)) prefill.email = user.email;

    const rawPhone = String(user?.phone || '').trim();
    if (!rawPhone.startsWith('google:')) {
        const digits = rawPhone.replace(/\D/g, '');
        if (rawPhone.startsWith('+') && digits.length >= 8 && digits.length <= 15) prefill.contact = `+${digits}`;
        else if (digits.length === 10) prefill.contact = `+91${digits}`;
        else if (digits.length > 10 && digits.length <= 15) prefill.contact = `+${digits}`;
    }

    // Razorpay preselects UPI only when both email and phone are supplied.
    if (prefill.email && prefill.contact) prefill.method = 'upi';
    return prefill;
};

// Prefer UPI for one-time checkout and show only UPI for UPI AutoPay setup.
export const getRazorpayUpiCheckoutConfig = ({ autopay = false } = {}) => ({
    display: {
        blocks: {
            upi: {
                name: autopay ? 'UPI AutoPay' : 'Pay via UPI',
                instruments: [{ method: 'upi' }],
            },
        },
        sequence: ['block.upi'],
        preferences: { show_default_blocks: !autopay },
    },
});
