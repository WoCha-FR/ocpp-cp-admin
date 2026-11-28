-- Variables initiales OCPP 2.0.1 des relevés : noms conformes au Device Model.
-- La spécification désigne ces variables par un nom préfixé (SampledDataTxUpdatedInterval), mais
-- sur le protocole le préfixe est le composant : SampledDataCtrlr.TxUpdatedInterval. Les relevés
-- alignés sur l'horloge relèvent d'un autre composant : AlignedDataCtrlr.Interval. Une borne
-- conforme répondait UnknownVariable.
--
-- Valeur et activation sont conservées. Si la variable au bon nom a déjà été ajoutée à la main,
-- elle fait foi : le renommage est ignoré (OR IGNORE) et l'ancienne ligne est supprimée.
-- Les variables relevées sur les bornes (chargepoint_variables) reflètent leur inventaire et ne
-- sont pas modifiées.

UPDATE OR IGNORE chargepoint_init_variables SET variable = 'Enabled'
  WHERE component = 'SampledDataCtrlr' AND variable = 'SampledDataEnabled';
UPDATE OR IGNORE chargepoint_init_variables SET variable = 'TxUpdatedInterval'
  WHERE component = 'SampledDataCtrlr' AND variable = 'SampledDataTxUpdatedInterval';
UPDATE OR IGNORE chargepoint_init_variables SET variable = 'TxUpdatedMeasurands'
  WHERE component = 'SampledDataCtrlr' AND variable = 'SampledDataTxUpdatedMeasurands';
UPDATE OR IGNORE chargepoint_init_variables SET variable = 'TxStartedMeasurands'
  WHERE component = 'SampledDataCtrlr' AND variable = 'SampledDataTxStartedMeasurands';
UPDATE OR IGNORE chargepoint_init_variables SET variable = 'TxEndedMeasurands'
  WHERE component = 'SampledDataCtrlr' AND variable = 'SampledDataTxEndedMeasurands';
UPDATE OR IGNORE chargepoint_init_variables SET component = 'AlignedDataCtrlr', variable = 'Interval'
  WHERE component = 'SampledDataCtrlr' AND variable = 'SampledDataAlignedDataInterval';

DELETE FROM chargepoint_init_variables
  WHERE component = 'SampledDataCtrlr' AND variable IN (
    'SampledDataEnabled', 'SampledDataTxUpdatedInterval', 'SampledDataTxUpdatedMeasurands',
    'SampledDataTxStartedMeasurands', 'SampledDataTxEndedMeasurands',
    'SampledDataAlignedDataInterval'
  );
