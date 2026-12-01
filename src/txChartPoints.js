'use strict';

// ── Points de la courbe d'énergie du détail d'une session ──
// Module pur (ni base, ni logger) : utilisé par GET /api/transactions/:id/values.

const { pointsFromCostDetails } = require('./tariff');

const toUnix = (iso) => Math.floor(new Date(iso).getTime() / 1000);

// Relevés d'énergie d'une session ; s'ils ont été purgés par la rétention, le détail du coût
// figé garde l'énergie cumulée à la fin de chaque tranche horaire (énergie seulement).
function sessionEnergyEntries(energieJson, costDetails) {
  if (energieJson) {
    try {
      const entries = JSON.parse(energieJson);
      if (Array.isArray(entries) && entries.length > 0) return entries;
    } catch {
      /* relevés illisibles : repli sur le détail du coût */
    }
  }
  return pointsFromCostDetails(costDetails).map((p) => ({
    x: Math.floor(p.x),
    offer: null,
    power: null,
    energy: Math.round(p.energy),
  }));
}

// Encadre la courbe par un point de départ (énergie 0 au start_time) et, pour une session close,
// un point de fin (énergie meter_stop - meter_start au stop_time) : sans relevé, ou quand le
// dernier relevé précède l'arrêt, la courbe s'arrêterait avant l'énergie réellement facturée.
// Un relevé déjà présent à ces instants (ou au-delà : relevés tardifs) n'est jamais doublé.
function withSessionBounds(energie, tx) {
  const points = Array.isArray(energie) ? [...energie] : [];
  if (tx.start_time) {
    const startUnix = toUnix(tx.start_time);
    if (points.length === 0 || points[0].x > startUnix) {
      points.unshift({ x: startUnix, offer: null, power: null, energy: 0 });
    }
  }
  if (tx.stop_time && tx.meter_stop != null && tx.meter_start != null) {
    const stopUnix = toUnix(tx.stop_time);
    if (points.length === 0 || points[points.length - 1].x < stopUnix) {
      points.push({
        x: stopUnix,
        offer: null,
        power: null,
        energy: Math.max(0, tx.meter_stop - tx.meter_start),
      });
    }
  }
  return points;
}

module.exports = { sessionEnergyEntries, withSessionBounds };
