// Genera código OTP de 6 dígitos
exports.generateOTP = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

// Fecha de expiración (15 minutos desde ahora)
exports.getExpiryDate = (minutes = 15) => {
    const date = new Date();
    date.setMinutes(date.getMinutes() + minutes);
    return date;
};