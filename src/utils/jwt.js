const jwt = require("jsonwebtoken");

const secret = process.env.JWT_SECRET;

if (!secret || secret.length < 32) {
    throw new Error("A valid JWT_SECRET is required");
}

function generateToken(user) {
    return jwt.sign(
        {
            role: user.role
        },
        secret,
        {
            subject: user.id,
            expiresIn: process.env.JWT_EXPIRES_IN || "24h",
            algorithm: "HS256",
            issuer: "tomato-live"
        }
    );
}

function verifyToken(token) {
    return jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: "tomato-live"
    });
}

module.exports = {
    generateToken,
    verifyToken
};