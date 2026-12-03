# EXPERIMENT — culoarea butonului „Rezervă locul”

> Ciornă pregătită pe baza datelor reale din Neon (producție). De citit și de ajustat de mine înainte de commit.

## Pe scurt
Am testat dacă butonul **„Rezervă locul”** din P1 (aplicația de parcare) primește mai multe click-uri
**verde** decât **albastru**. După 7 zile, cu **7 utilizatori reali**, rezultatul este
**„nu e semnificativ încă”** (p ≈ 0,35): diferența observată poate fi complet întâmplătoare,
iar eșantionul a fost mult sub minimul necesar (294 de utilizatori pe variantă).

## Ipoteza
Un buton verde („mergi mai departe”) duce la mai multe rezervări decât unul albastru.
- **H0:** rata de rezervare e aceeași pentru albastru și verde.
- **H1:** ratele diferă (test bilateral).

## Setup
| | |
|---|---|
| Aplicația | P1, https://web2-lab-0c75.onrender.com/p1/ |
| Flag | `reserve-button-color` (multivariat), mediul `prod` |
| Variante | `blue` `#2563EB` = control (valoarea implicită), `green` `#15803D` |
| Alocare | 50 / 50, după bucket-ul determinist `hash(flag_key + user_id)` (D-004) |
| Utilizatori | colegi de grupă, fiecare cu un id anonim în `localStorage` (D-006) |
| Metrica | `reserve_click`: o rezervare validă (un loc liber ales), D-012 |
| Perioada | 2026-11-26 08:05 – 2026-12-03 08:05, ora României (7 zile) |

**Definiții (D-005):**
- **expunere** = utilizatorul a văzut butonul în varianta lui; contează o singură dată per utilizator;
- **conversie** = o rezervare validă **după** prima expunere; contează o singură dată per utilizator;
- un utilizator a cărui pagină nu a primit configurația în 5 s vede controlul și **nu** este numărat (D-013).

## Metoda statistică (D-001, D-021)
- test z pe două proporții, bilateral, α = 0,05, putere 80%;
- p-value cu eroarea standard comună (pooled); interval de încredere 95% Wald (unpooled);
- eșantion minim calculat dinainte: rata de bază presupusă 20%, efect minim detectabil +10 pp → **294 de utilizatori pe variantă**;
- „semnificativ” doar dacă p < 0,05 **și** ambele variante au atins eșantionul minim; altfel „nu e semnificativ încă”.

## Cum a rulat
- înainte de start am șters din baza de producție evenimentele de test (au rămas 0 expuneri și 0 conversii);
- am trimis link-ul colegilor de grupă pe 26.11 la 08:05 (de completat: dacă și când am mai trimis reamintiri);
- pe durata experimentului am înghețat P1, SDK-ul, flag-ul și datele (D-016): fără deploy, fără modificări;
- m-am uitat la numărul total de expuneri și conversii pe parcurs, dar **nu am oprit experimentul mai devreme** și nu am luat decizii pe baza cifrelor intermediare (fără peeking).

## Rezultate (fereastra 26.11 08:05 – 03.12 08:05)
| Variantă | Utilizatori expuși | Au rezervat | Rată |
|---|---|---|---|
| `blue` (control) | 6 | 3 | 50,0% |
| `green` | 1 | 1 | 100,0% |
| **Total** | **7** | **4** | 57,1% |

| Statistică | Valoare |
|---|---|
| Diferența (green − blue) | +50,0 pp |
| z | 0,94 |
| p-value (bilateral) | ≈ 0,35 |
| Interval de încredere 95% (Wald) | +10,0 … +90,0 pp (vezi limitarea 3) |
| Eșantion minim atins? | nu (6 și 1 din 294 per variantă) |
| **Verdict** | **Nu e semnificativ încă** |

## Interpretare
Nu pot spune că verdele convertește mai bine. Diferența de +50 pp vine dintr-un **singur utilizator**
în varianta verde, care a rezervat. Cu p ≈ 0,35, o diferență cel puțin atât de mare ar apărea des
doar din întâmplare, chiar dacă cele două culori ar fi la fel de bune.
Rezultatul corect este exact cel afișat de dashboard: **„nu e semnificativ încă”**.

## Limitări
1. **Eșantionul e mult prea mic.** 7 utilizatori față de ~588 necesari (294 × 2). Experimentul nu
   are putere statistică să detecteze nici măcar efectul de +10 pp pe care l-am planificat.
2. **Împărțirea a ieșit 6 la 1, nu 50/50.** La 7 utilizatori, o abatere cel puțin atât de mare apare
   din întâmplare în ~12,5% din cazuri (test binomial bilateral), deci nu indică o greșeală în
   bucketing. Bucketing-ul e acoperit de teste cu vectori de referință; la un eșantion mare aș
   verifica explicit împărțirea (sample ratio mismatch).
3. **Intervalul Wald nu e de încredere la eșantioane mici.** Varianta verde are 1 din 1 (100%), iar
   formula Wald îi dă variație zero, deci intervalul pare să excludă zero deși p ≈ 0,35. La numere
   mici ar trebui folosit un interval Wilson sau Newcombe. E o limită a metodei alese, nu a datelor.
4. **Utilizatorii nu sunt reprezentativi.** Colegi de grupă, care știau că e un proiect și care au
   intrat la cererea mea, nu clienți reali ai unei parcări.
5. **Metrica e un click, nu o rezervare reală.** P1 simulează locurile; nu există plată sau sosire.
6. **Pentru experimentele viitoare:** de la versiunea cu actualizări live (D-013), dacă flag-ul se
   schimbă cât pagina e deschisă, butonul se recolorează, dar conversia se numără tot la prima
   culoare văzută. Nu a afectat acest experiment (deploy-ul a venit după încheiere).

## Ce aș face diferit
- aș rula experimentul pe o aplicație cu mai mulți utilizatori reali sau mai mult timp, până la
  eșantionul minim calculat;
- aș testa o diferență mai mare (efect minim mai mare înseamnă eșantion minim mai mic);
- aș folosi un interval Wilson / Newcombe și o verificare automată a împărțirii 50/50;
- aș decide dinainte o regulă de oprire și aș păstra-o (am făcut asta: 7 zile, fără oprire mai devreme).

## Reproducere
Interogarea (doar citire) rulată pe 2026-12-03 în Neon, branch-ul `production`:
```sql
SELECT env.name AS mediu,
       x.variant AS varianta,
       count(*) AS expusi,
       count(c.user_id) AS convertiti
FROM exposures x
JOIN experiments ex ON ex.id = x.experiment_id
JOIN environments env ON env.id = ex.environment_id
LEFT JOIN conversions c
  ON c.experiment_id = x.experiment_id
 AND c.user_id = x.user_id
 AND c.converted_at < '2026-12-03 06:05:00+00'
WHERE x.exposed_at < '2026-12-03 06:05:00+00'
GROUP BY env.name, x.variant
ORDER BY 1, 2;
```
Calcul: p̂ comun = 4/7; SE comun = √(p̂(1−p̂)(1/6 + 1/1)) ≈ 0,535; z = 0,5 / 0,535 ≈ 0,94;
p = 2·(1 − Φ(0,94)) ≈ 0,35. De verificat după deploy că ecranul „Experimente” din dashboard arată aceleași cifre.
