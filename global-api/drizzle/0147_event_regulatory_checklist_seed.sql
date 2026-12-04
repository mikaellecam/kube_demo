-- The regulatory checklist's starting data (GENERAL-168), drafted 2026-10-18 as a
-- starting point, not legal advice: the BDE edits all of it from the dashboard.
-- Items marked "à vérifier" need checking with the mairie, the school or the
-- trésorier. Characteristics are matched by name, so this runs after 0146.
--
-- Idempotent: a name or title already present (live, any case) is skipped, and
-- a type's defaults are only set while still empty.
INSERT INTO "event_characteristics" ("name")
SELECT v."name" FROM (VALUES ('Alcool'), ('Musique amplifiée'), ('Billetterie payante'), ('Sur le campus'), ('Hors campus'), ('Voie publique ou extérieur'), ('Restauration'), ('Nuitée'), ('Transport'), ('Prestataire externe')) AS v("name")
WHERE NOT EXISTS (SELECT 1 FROM "event_characteristics" c WHERE lower(c."name") = lower(v."name") AND c."deleted_at" IS NULL);
--> statement-breakpoint
UPDATE "event_project_types" SET "default_characteristic_ids" = ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool', 'musique amplifiée', 'billetterie payante'))
WHERE lower("name") = lower('Soirée') AND "deleted_at" IS NULL AND "default_characteristic_ids" = '{}'::uuid[];
--> statement-breakpoint
UPDATE "event_project_types" SET "default_characteristic_ids" = ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool', 'musique amplifiée', 'billetterie payante', 'restauration', 'prestataire externe'))
WHERE lower("name") = lower('Gala') AND "deleted_at" IS NULL AND "default_characteristic_ids" = '{}'::uuid[];
--> statement-breakpoint
UPDATE "event_project_types" SET "default_characteristic_ids" = ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool', 'musique amplifiée', 'billetterie payante', 'hors campus', 'nuitée', 'transport'))
WHERE lower("name") = lower('WEI') AND "deleted_at" IS NULL AND "default_characteristic_ids" = '{}'::uuid[];
--> statement-breakpoint
UPDATE "event_project_types" SET "default_characteristic_ids" = ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('sur le campus'))
WHERE lower("name") = lower('Conférence') AND "deleted_at" IS NULL AND "default_characteristic_ids" = '{}'::uuid[];
--> statement-breakpoint
UPDATE "event_project_types" SET "default_characteristic_ids" = ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('billetterie payante', 'hors campus', 'nuitée', 'transport'))
WHERE lower("name") = lower('Voyage') AND "deleted_at" IS NULL AND "default_characteristic_ids" = '{}'::uuid[];
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Lieu réservé et convention d''occupation signée', 'Réserver la salle et faire signer la convention d''occupation par le gestionnaire du lieu.', -30, '{}'::uuid[], true, 0
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Lieu réservé et convention d''occupation signée') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Attestation d''assurance RC de l''association transmise au lieu', 'Demander l''attestation de responsabilité civile à l''assureur du BDE et l''envoyer au gestionnaire du lieu.', -15, '{}'::uuid[], true, 1
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Attestation d''assurance RC de l''association transmise au lieu') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Mention droit à l''image dans la communication', 'Indiquer sur la billetterie ou l''inscription que des photos et vidéos seront prises, et comment s''y opposer.', -14, '{}'::uuid[], false, 2
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Mention droit à l''image dans la communication') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Référents HVSS désignés et formés, affiche HVSS prête', 'Nommer au moins deux référents HVSS présents pendant tout l''événement et préparer l''affiche avec leurs contacts.', -7, '{}'::uuid[], false, 3
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Référents HVSS désignés et formés, affiche HVSS prête') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Numéros d''urgence et contact d''écoute affichés sur place', 'Afficher le 15, le 112, le contact de la cellule d''écoute et celui des référents HVSS.', -1, '{}'::uuid[], false, 4
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Numéros d''urgence et contact d''écoute affichés sur place') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'État des lieux de sortie', 'Faire l''état des lieux avec le gestionnaire et noter tout dégât.', 1, '{}'::uuid[], false, 5
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('État des lieux de sortie') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Accord de l''établissement pour l''événement', 'Demander l''accord de l''école pour un événement sur le campus (délai à vérifier avec l''administration).', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('sur le campus')), true, 6
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Accord de l''établissement pour l''événement') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Accord explicite de l''établissement pour l''alcool', 'L''alcool sur le campus demande un accord écrit de l''école (délai à vérifier).', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool', 'sur le campus')), true, 7
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Accord explicite de l''établissement pour l''alcool') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Autorisation de débit de boissons temporaire en mairie', 'Demande en mairie, groupe 3 au maximum (bière, vin, cidre), 5 autorisations par an et par association (délai à vérifier avec la mairie).', -21, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), true, 8
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Autorisation de débit de boissons temporaire en mairie') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Dispositif prévisionnel de secours évalué avec une association agréée', 'L''association de secours dimensionne le dispositif selon l''effectif attendu et le risque. La contacter tôt.', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 9
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Dispositif prévisionnel de secours évalué avec une association agréée') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Agents de sécurité d''une société agréée CNAPS', 'Selon les exigences du lieu ou de l''assureur. Vérifier l''agrément CNAPS de la société.', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 10
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Agents de sécurité d''une société agréée CNAPS') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Capacité ERP du lieu et plan d''évacuation vérifiés', 'Vérifier la capacité maximale autorisée du lieu et les issues de secours avec le gestionnaire.', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 11
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Capacité ERP du lieu et plan d''évacuation vérifiés') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Déclaration en mairie ou préfecture si requise', 'Vérifier auprès de la mairie si l''événement doit être déclaré (délai à vérifier).', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 12
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Déclaration en mairie ou préfecture si requise') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Stand de prévention : éthylotests, eau, préservatifs, bouchons d''oreille', 'Commander le matériel ou contacter une association de prévention.', -14, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 13
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Stand de prévention : éthylotests, eau, préservatifs, bouchons d''oreille') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Pas d''open bar ni de formule à volonté, boissons sans alcool et eau gratuite', 'Interdit par la loi HPST de 2009. Prévoir des boissons sans alcool et de l''eau gratuite.', -7, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 14
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Pas d''open bar ni de formule à volonté, boissons sans alcool et eau gratuite') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Retour sécurisé organisé, navettes ou capitaine de soirée', 'Organiser des navettes ou un système de capitaine de soirée.', -7, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 15
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Retour sécurisé organisé, navettes ou capitaine de soirée') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Affiche protection des mineurs, pas de vente aux mineurs', 'Affiche obligatoire au bar, contrôle de l''âge en cas de doute.', -1, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('alcool')), false, 16
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Affiche protection des mineurs, pas de vente aux mineurs') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Déclaration SACEM', 'Déclarer la diffusion de musique à la SACEM avant l''événement.', -15, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('musique amplifiée')), true, 17
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Déclaration SACEM') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT '102 dB(A) maximum, protections auditives gratuites, zone de repos', 'Décret 2017-1244 : limite sonore, bouchons d''oreille gratuits et zone de repos auditif. À voir avec le DJ ou la sono.', -7, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('musique amplifiée')), false, 18
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('102 dB(A) maximum, protections auditives gratuites, zone de repos') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Déclaration des recettes à la SACEM', 'Déclarer les recettes après l''événement (délai à vérifier).', 10, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('musique amplifiée')), false, 19
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Déclaration des recettes à la SACEM') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Vérifier le quota de manifestations de soutien exonérées', '6 par an. À vérifier avec le trésorier avant de lancer la billetterie.', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('billetterie payante')), false, 20
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Vérifier le quota de manifestations de soutien exonérées') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Caisse et billetterie préparées avec la trésorerie', 'Fond de caisse, terminal de paiement, suivi des ventes avec le trésorier.', -7, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('billetterie payante')), false, 21
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Caisse et billetterie préparées avec la trésorerie') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Autorisation d''occupation du domaine public', 'Demande en mairie pour un événement sur la voie publique ou en extérieur.', -30, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('voie publique ou extérieur')), true, 22
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Autorisation d''occupation du domaine public') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Traiteur déclaré ou règles d''hygiène respectées, allergènes affichés', 'Vérifier le traiteur, ou les règles d''hygiène si la nourriture est préparée par le BDE. Afficher les allergènes.', -7, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('restauration')), false, 23
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Traiteur déclaré ou règles d''hygiène respectées, allergènes affichés') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Contrat d''hébergement, liste nominative avec contacts d''urgence', 'Contrat signé avec l''hébergement, liste des participants avec un contact d''urgence chacun.', -14, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('nuitée')), true, 24
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Contrat d''hébergement, liste nominative avec contacts d''urgence') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Plan des chambres, référents de nuit HVSS et secours', 'Répartition des chambres et référents joignables toute la nuit.', -7, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('nuitée')), false, 25
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Plan des chambres, référents de nuit HVSS et secours') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Contrat transporteur et liste des passagers', 'Contrat signé avec l''autocariste, liste des passagers par véhicule.', -21, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('transport')), true, 26
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Contrat transporteur et liste des passagers') AND i."deleted_at" IS NULL);
--> statement-breakpoint
INSERT INTO "event_checklist_items" ("title", "instructions", "due_offset_days", "required_characteristic_ids", "requires_document", "sort_order")
SELECT 'Devis signé et attestation d''assurance du prestataire', 'Pour chaque prestataire : devis signé et attestation de responsabilité civile professionnelle.', -14, ARRAY(SELECT c."id" FROM "event_characteristics" c WHERE c."deleted_at" IS NULL AND lower(c."name") IN ('prestataire externe')), true, 27
WHERE NOT EXISTS (SELECT 1 FROM "event_checklist_items" i WHERE lower(i."title") = lower('Devis signé et attestation d''assurance du prestataire') AND i."deleted_at" IS NULL);
