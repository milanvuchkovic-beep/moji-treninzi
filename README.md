# Moji treninzi

Lični pregled treninga snage, veslanja i telesnih mera. Statička aplikacija na GitHub Pages; Hevy ostaje alat za beleženje treninga, a Google Sheets glavni izvor istorije.

## Pregled i dnevnik

Početni ekran prikazuje izabrani period, poslednji trening, radni obim i tempo svih zabeleženih veslačkih deonica. Podrazumevani period je poslednjih 30 kalendarskih dana, uključujući današnji. Jedan filter važi za pregled, grafikone, veslanje, raspodelu po mišićima i dnevnik. Lični rekordi i detalji vežbe eksplicitno koriste celu istoriju.

- **Detalji / Uporedi:** čitljive serije, zagrevanja, opterećenje, ponavljanja, vremena, RPE i superserije. Poređenje prvo traži prethodni trening istog naslova, a zatim prethodnu pojavu iste vežbe. Razlika u obimu nije tvrdnja o ukupnom napretku.
- **Vežbe u fokusu:** smislen početni izbor, pretraga vežbi i omiljene sačuvane na uređaju. Detalji pokazuju poslednje i prethodne serije i najveću zabeleženu radnu kilažu; ne predstavljaju procenu 1RM.
- **Dnevnik:** pretraga, tip treninga iz stvarnih metrika, grupisanje po mesecima i po 20 treninga uz „Učitaj još“.
- **Mere:** poseban odeljak. Zaglavlje koristi poslednju zabeleženu težinu sa datumom, ne statičku masu ili tvrdnju o zdravstvenom stanju. Grafikon se pojavljuje tek od dva merenja.

## Dodavanje i uređivanje treninga

Na telefonu: Hevy → Share kao tekst → kopiraj → **Dodaj trening** → nalepi → proveri pregled → **Sačuvaj treninge**. Podržani su engleski datumi sa vremenom `16:40` ili `4:40pm`, serije u kg, ponavljanja, kilometri i trajanje. Za kompletnu istoriju izaberi Hevy `.csv`, do 10 MB.

Pregled ništa ne čuva niti šalje. Prikazuje broj ulaznih i prepoznatih serija, treninge, vežbe i moguće zamene. Neprepoznata serija, neispravan broj, datum ili nepotpun CSV **zaustavljaju uvoz**, umesto da tiho sačuvaju samo prepoznati deo. Hevy nula ponavljanja je dozvoljena vrednost, ne greška celog izvoza.

U **Detalji → Uredi trening** uređuju se naziv, datum, početak/kraj, beleške, vežbe i serije. Stabilni ID ostaje isti i posle promene naziva ili datuma. Svaka promena je nova, dodavana revizija; upis šalje očekivanu reviziju, pa konkurentna promena na drugom uređaju izaziva konflikt, a ne tiho prepisivanje. Sačuvani nacrt i identifikator operacije ostaju dostupni za oporavak/proveru.

**U korpu** traži potvrdu za konkretan trening. Brisanje je nova revizija, nije trajno uklanjanje: stare serije i revizije ostaju u tabeli. Brisanje može da se vrati; posle potvrde vraćanje je nova revizija. Na drugom uređaju promena i stanje korpe se vide nakon **Sinhronizuj Sheets** i CSV osveženja.

## Čuvanje i potvrda tabele

Lokalne izmene i Hevy upisi čuvaju se u trajnom outbox-u i ne šalju se automatski pri otvaranju aplikacije. Izmene koje čekaju slanje, čiji je ishod nepoznat ili su u konfliktu ostaju dostupne; proveri ih u **Pregled izmena**. Koristi **Proveri / pošalji izmene** za izmene i **Proveri / pokušaj ponovo** za stare lokalne Hevy upise. Ponovljeni zahtev koristi isti opId, da bi se mogao bezbedno prepoznati.

**Sinhronizuj Sheets** čita treninge i mere; CSV može kasniti nekoliko minuta. GET provere čitaju mogućnosti protokola i minimalne potvrde/statusne podatke, ne treninge. Ključ vlasnika potreban je za POST mutacije. Po želji ga zapamti lokalno; zadano je da ostane samo u trenutnoj sesiji pregledača. Lokalna trajnost i rezervne kopije i dalje zavise od podataka pregledača.

## Aktivacija Apps Script-a (još nije urađena)

Nova verzija Apps Script-a **nije postavljena samom objavom ovog repozitorijuma**. Dok je aktivan stari deployment, aplikacija odbija mutacije pre slanja podataka — uključujući uvoz treninga i telesne mere. Stari deployment ne koristi se kao rezervni put za upis.

Za aktivaciju prati detaljan vodič [`google-apps-script/PODESAVANJE.md`](google-apps-script/PODESAVANJE.md): u Google Sheets Apps Script editoru zameni `Code.gs`, ručno izaberi i pokreni `setupTracker`, preuzmi privatni ključ iz log-a, sačuvaj skriptu, zatim objavi **New version** postojećeg web-app deployment-a. Potom u aplikaciji podesi `/exec` adresu i ključ u **Dnevnik → Podešavanja upisa** i proveri protokol. Skripta čuva hash ključa, a ne sam ključ; nikad ga ne stavljaj u javni repozitorijum.

## Izvoz i vraćanje

U **Dnevnik → Izvoz i rezervna kopija**:

- **CSV izvoz:** sve serije, svih 17 kolona: postojećih 15 plus `Workout_id` i `Revision`. Beleške koje mogu biti protumačene kao spreadsheet formule dobijaju zaštitni apostrof. Stari 15-kolonski CSV i dalje je kompatibilan za uvoz. Serverski Sheet za protokol ima 22 kolone (15 podataka + 7 polja protokola); nasleđeni 15-kolonski format i dalje podržava stari tekstualni uvoz, ali nije protokol za nove mutacije.
- **JSON kopija:** lokalno učitani treninzi, telesne mere i stanje upisa nezavisno od perioda. Sadrži `protocolState`; može da sadrži i sirovi `mutationRecovery` tekst za oporavak oštećenog stanja. Ne sadrži vlasnički ključ ni tajne.
- **Vrati JSON:** validira i sažima kopiju pre potvrđenog lokalnog spajanja. Oprezno čuva novije potvrđene revizije, ne čuva lažno potvrđeno stanje iz stare kopije, a tačni pending opId-i ostaju očuvani. Vraćanje/merge je lokalno — **ne šalje ništa automatski u Sheets**. Konflikte treba pregledati, ne forsirati stariju kopiju preko novije revizije.

## Značenje metrika

- Radne serije isključuju serije eksplicitno označene `warmup`. Neoznačena deonica se ne proglašava zagrevanjem na osnovu pretpostavke. Svaka vežba u mišićnoj analitici ide u jednu primarnu grupu; sekundarni mišići se ne sabiraju dodatno. Kardio i mobilnost su odvojene grupe.
- Obim na sažetim karticama koristi tačno upisano opterećenje × ponavljanja, bez udvostručavanja bučica i bez nagađanja telesne mase. Postojeći analitički grafikoni za neasistirani zgib bez kilaže koriste poslednju telesnu meru do datuma treninga, kada postoji; to je označeno uz grafikone. Tonaža nije ocena kvaliteta treninga.
- Rekord na 500 m koristi stvarne deonice od 500 m, ne nekadašnji opseg 450–550 m. Tempo sa drugih distanci je preračunati `/500 m`, ne rekord na preveslanih 500 m.
- Numeričko poređenje 500 m protokola zahteva jednak broj stvarnih intervala i jednake eksplicitne beleške o pauzama. Nepoznate pauze nisu dokaz istih uslova.
- Vati iz tempa su **izračunata prosečna snaga intervala**, ne vršna snaga zaveslaja. `kcal/h` je procena. Projekcija 2000 m pretpostavlja održavanje tempa bez odmora, nije prognoza rezultata. Damper nije mera intenziteta; drag faktor nije izmišljen iz Hevy teksta.
- Tehnički vodiči su odvojene lične i istorijske beleške, ne automatska procena trenutnog zdravlja ili zamena za stručni pregled.

## Podaci i privatnost

Migracija je već završena: aktivna tabela sadrži **376 treninga i 7.340 serija**, od 17. marta 2023. do 2. decembra 2026. **Ne pokreći ponovo migraciju/import kompletne istorije.** Pregled i dalje čita objavljeni CSV taba `gid=0`; tab `Mera` čuva telesne mere. Stari sadržaj je u skrivenom `Backup_pre_Hevy_20261203`, a provereni uvoz u skrivenom `Import_Hevy_20261203`. Ti tabovi nisu aktivni izvori; migracija nije menjala `Mera`.

Istorija treninga nije ugrađena u trenutni HTML. `localStorage` je keš i red lokalnih upisa, ne novi javni izvor. Uklanjanje hardkodovane istorije iz aktuelnog koda ne briše istoriju ranijih Git commitova. **Repozitorijum i objavljeni CSV ostaju javni.** Zaštićen upis ne znači privatno čitanje: nema garancije potpunog ili privatnog čitanja; GET daje mogućnosti i minimalne potvrde, dok je CSV i dalje javno objavljen.

## Kolone, kod i testovi

Prvih devet kolona ostaje kompatibilno: `Date, Workout, Exercise, Set, Weight_kg, Reps, Distance_km, Duration_sec, Notes`. Dodatnih šest metapodataka su `Workout_notes, Start_time, End_time, Set_type, RPE, Superset_id`. Protokol dodaje `Workout_id, Revision, Deleted, Updated_at, Operation_id, Set_count, Operation_hash`.

Aplikacija ostaje bez framework-a i build koraka. Analitika i ranije UI funkcije su u `analytics.js`, `data-tools.js`, `sync-queue.js`, `workout-ui.js` i `enhancements.js`. Revizije, transport, uređivač i povezivanje sa aplikacijom su u `tracker-protocol.js`, `tracker-remote.js`, `workout-editor.js` i `mutation-integration.js`, uz odvojene stilske fajlove. Postojeći parser, Sheets adapter i grafikoni ostaju u `index.html`.

Node.js 18 ili noviji, bez dodatnih paketa:

```sh
node --test tests/*.test.cjs
```

Testovi koriste sintetičke primere bez mrežnih poziva: Hevy datumi, validacija, JSON/CSV povratak, metrike, lokalni red, konflikti/oporavak i odgovori pogrešnim redom. Apps Script testovi koriste simuliranu tabelu. UI testovi su odvojeni; stvarna istorija se samo čita, a svi testni upisi idu u lokalnu simulaciju tabele.
