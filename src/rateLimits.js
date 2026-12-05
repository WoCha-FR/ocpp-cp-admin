'use strict';

// ── Limites de requêtes de l'interface web (par adresse du client) ──
// Clé : req.ip (suit le réglage trust proxy d'Express, webui.trustProxy), adresses IPv6
// regroupées par /56. ipKeyGenerator attend une adresse : passé directement en keyGenerator,
// il recevait la requête et renvoyait l'objet lui-même, si bien qu'aucune limite ne
// s'appliquait (jusqu'à la 1.1.0).
//
// webui.trustProxy = true fait confiance à X-Forwarded-For : sans danger derrière Traefik, qui
// remplace cet en-tête pour les clients extérieurs (aucun forwardedHeaders.trustedIPs) ; la
// validation « trust proxy trop permissif » d'express-rate-limit est donc désactivée.

const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const MINUTE = 60 * 1000;

const clientIpKey = (req) => ipKeyGenerator(req.ip);

function limiter(options) {
  return rateLimit({
    keyGenerator: clientIpKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'ERR_TOO_MANY_REQUESTS' },
    validate: { trustProxy: false },
    ...options,
  });
}

function createRateLimiters() {
  return {
    // API : 300 requêtes / minute, requêtes NON authentifiées seulement (page de connexion,
    // connexions, liens de réinitialisation…). Un utilisateur connecté
    // n'est pas limité : l'interface recharge la page affichée à chaque événement de borne
    // (heartbeat, relevé, état), un parc actif dépasse vite ce seuil.
    api: limiter({
      windowMs: MINUTE,
      max: 300,
      skip: (req) => typeof req.isAuthenticated === 'function' && req.isAuthenticated(),
    }),
    // Connexion : 10 échecs / 15 minutes (les connexions réussies ne comptent pas : plusieurs
    // personnes derrière la même adresse ne se bloquent pas entre elles)
    login: limiter({ windowMs: 15 * MINUTE, max: 10, skipSuccessfulRequests: true }),
    // Mot de passe oublié : 5 demandes / 15 minutes, par adresse et non par e-mail (pas de
    // blocage ciblé d'un compte par un tiers)
    forgotPassword: limiter({ windowMs: 15 * MINUTE, max: 5 }),
    // E-mail de test (administration) : 5 envois / 15 minutes, pour ne pas faire de l'application
    // un relais d'envoi en boucle vers le serveur SMTP
    testEmail: limiter({ windowMs: 15 * MINUTE, max: 5 }),
  };
}

module.exports = { createRateLimiters, clientIpKey };
