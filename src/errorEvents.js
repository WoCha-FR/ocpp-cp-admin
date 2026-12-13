'use strict';

// Niveau d'une alerte « status_error » :
// - blocking_cp : statut Faulted sur le connecteur 0 (borne entière en panne)
// - blocking    : statut Faulted sur un connecteur / EVSE (connecteur en panne)
// - warning     : code d'erreur remonté sans statut Faulted (la borne peut continuer à charger,
//                 ex. HighTemperature en Charging ; en 2.0.1, Problem sans StatusNotification Faulted)
// Les autres types d'événement (disconnect, heartbeat_timeout…) n'ont pas de niveau.
const ERROR_LEVELS = ['blocking', 'warning'];

function classifyErrorEvent(e) {
  if (!e || e.event_type !== 'status_error') return null;
  if (e.status === 'Faulted') {
    return e.connector_id === 0 && e.evse_id == null ? 'blocking_cp' : 'blocking';
  }
  return 'warning';
}

function withErrorLevel(e) {
  return { ...e, level: classifyErrorEvent(e) };
}

module.exports = { ERROR_LEVELS, classifyErrorEvent, withErrorLevel };
