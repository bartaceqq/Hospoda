// Chyba, kterou můžeme bezpečně ukázat klientovi (status + kód + česká hláška)
class AppError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

module.exports = { AppError };
