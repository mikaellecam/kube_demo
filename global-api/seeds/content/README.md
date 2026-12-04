# Contenus applicatifs — brouillons rédactionnels

Textes prêts à coller dans le dashboard BDI pour remplir les rubriques
éditoriales de l'app. **Rien ici n'est lu par le code** : ce sont des brouillons
versionnés, la source de vérité reste la base (les BDE éditent ensuite dans le
dashboard, sans passer par une release).

## Où coller quoi

| Fichiers | Écran mobile | Page dashboard |
| --- | --- | --- |
| `guides/` (7 cartes) | Menu → « Guides de démarrage » | `/application/guides` |
| `avantages/` (7 cartes) | Menu → « Mes avantages BDE » | `/application/avantages` |
| `international/` (6 cartes) | Menu → « Étudiants internationaux » | `/application/international` |
| `chants/` (2 cartes) | Menu → « Les chants de l'INSA HdF » | `/application/chants` |
| `pourquoi-cotiser/items.md` (8 lignes) | Profil → « Pourquoi cotiser ? » | `/application/pourquoi-cotiser` |
| `avantages-carte/items.md` (8 lignes) | Profil → « Les avantages de la carte BDE » | `/application/avantages-carte` |
| `contacts.json` (8 catégories, 34 entrées) | Menu → « À qui m'adresser ? » | `/application/adresser` |

## Format des fichiers `.md`

Un fichier = **une carte**. L'en-tête YAML porte les champs du formulaire du
dashboard, le corps du fichier est le markdown de la page de détail :

```yaml
---
collection: guides       # la rubrique (= slug d'URL, = valeur de l'enum en base)
title: "…"               # 160 car. max — titre de la carte et de la page
subtitle: "…"            # 280 car. max — la ligne sous le titre (facultatif)
emoji: "🎒"              # visuel de carte quand il n'y a pas d'image
sortOrder: 0             # ordre manuel (croissant)
isPublished: true        # false = brouillon, invisible côté étudiant
todo:                    # ce qui manque (voir « À COMPLÉTER » plus bas)
  - "…"
---
```

Les deux rubriques du **profil** (`pourquoi-cotiser`, `avantages-carte`) sont
« description-only » : pas de page de détail, donc pas de corps markdown. Leurs
items sont regroupés dans un seul `items.md`, un bloc `###` par ligne de la liste
(titre + emoji d'un côté, paragraphe → champ *Description* de l'autre).

## Markdown supporté

Le rendu mobile (`components/ui/markdown.tsx`, parser `marked`) accepte :
titres, paragraphes, **gras**, *italique*, `code`, liens, listes ordonnées et à
puces (imbriquées), citations, blocs de code, séparateurs.

Ne sont **pas** rendus : tableaux, images dans le corps, HTML brut. Les liens ne
sont ouverts que s'ils sont en `http(s)://` — écris-les en entier.

## Convention « À COMPLÉTER »

Tout ce qui dépend d'un fait local invérifiable depuis le code (numéros internes,
horaires, bâtiments, liste des partenaires, paroles des chants) est signalé —
**aucune donnée n'a été inventée**. Deux formes, et une règle : *un contenu
publiable ne montre jamais un placeholder à un étudiant*.

1. **Carte / entrée `isPublished: false`** — le contenu n'est qu'un gabarit
   (partenaires, fiches chants, contacts scolarité). Les marqueurs
   `À COMPLÉTER — BDE` sont laissés **dans le corps**, à remplacer avant
   publication.
2. **Carte / entrée publiée + liste `todo`** (`_todo` dans `contacts.json`) — le
   texte est diffusable tel quel, mais il manque les infos locales listées. Le
   corps, lui, est propre.

Avant de publier : `grep -r "À COMPLÉTER" .` doit rester silencieux sur tout ce
qui est passé en publié.

Les numéros **nationaux** présents (15, 17, 18, 112, 114, 3919, 3114, 3018,
116 117, 116 006, 39 89, 0 800 235 236, 0 800 08 11 11, 0 980 980 930,
0 800 23 13 13, 0 800 05 95 95, 09 72 39 40 50, 09 69 39 00 00) sont réels,
gratuits et vérifiables : ils partent tels quels.

## Reste à trancher côté BDE

- **`chants/`** ne contient aucune parole : le répertoire est une source locale,
  et il mérite une relecture (rien de sexiste, raciste ou dégradant) au moment de
  la saisie. `02-modele-de-fiche-chant.md` est le gabarit à dupliquer.
- **`avantages/`** : 4 cartes sur 7 attendent la liste réelle des partenaires.
- **`contacts.json`** : 7 entrées sur 34 sont livrées non publiées, toutes dans
  les sections scolarité / campus.
