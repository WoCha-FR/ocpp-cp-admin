'use strict';

const { classifyErrorEvent, withErrorLevel } = require('../../src/errorEvents');

describe('classifyErrorEvent', () => {
  it('Faulted sur le connecteur 0 (1.6) → panne borne', () => {
    expect(
      classifyErrorEvent({ event_type: 'status_error', status: 'Faulted', connector_id: 0 })
    ).toBe('blocking_cp');
  });

  it('Faulted sur un connecteur → panne connecteur', () => {
    expect(
      classifyErrorEvent({ event_type: 'status_error', status: 'Faulted', connector_id: 1 })
    ).toBe('blocking');
  });

  it('Faulted 2.0.1 sur EVSE (connector_id 0 mais evse_id renseigné) → panne connecteur', () => {
    expect(
      classifyErrorEvent({
        event_type: 'status_error',
        status: 'Faulted',
        connector_id: 0,
        evse_id: 1,
      })
    ).toBe('blocking');
  });

  it('code erreur pendant une charge (HighTemperature en Charging) → avertissement', () => {
    expect(
      classifyErrorEvent({
        event_type: 'status_error',
        status: 'Charging',
        connector_id: 1,
        error_code: 'HighTemperature',
      })
    ).toBe('warning');
  });

  it('2.0.1 Problem sans Faulted (status null) → avertissement', () => {
    expect(
      classifyErrorEvent({ event_type: 'status_error', status: null, evse_id: 1 })
    ).toBe('warning');
  });

  it.each(['disconnect', 'heartbeat_timeout', 'security_event', 'notify_event'])(
    '%s → pas de niveau',
    (type) => {
      expect(classifyErrorEvent({ event_type: type, status: 'Faulted' })).toBeNull();
    }
  );

  it('withErrorLevel ajoute le champ level sans modifier l\'objet source', () => {
    const src = { id: 1, event_type: 'status_error', status: 'Faulted', connector_id: 2 };
    const out = withErrorLevel(src);
    expect(out).toMatchObject({ id: 1, level: 'blocking' });
    expect(src.level).toBeUndefined();
  });
});
