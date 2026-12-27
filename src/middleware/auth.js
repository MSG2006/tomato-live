const { verifyToken } = require("../utils/jwt");

function authenticate(req, res, next) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
            success: false,
            error: {
                code: "UNAUTHORIZED",
                message: "Authentication token required"
            }
        });
    }

    const token = authHeader.slice(7).trim();

    try {
        const decoded = verifyToken(token);

        req.user = {
            id: decoded.sub,
            role: decoded.role, expires: decoded.exp * 1000
        };

        next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            error: {
                code: "INVALID_TOKEN",
                message: "Invalid or expired token"
            }
        });
    }
}

function authorize(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user ||
            !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                error: {
                    code: "FORBIDDEN",
                    message: "Insufficient permissions"
                }
            });
        }

        next();
    };
}

module.exports = {
    authenticate,
    authorize
};