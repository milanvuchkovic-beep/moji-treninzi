# Moji treninzi

Lični pregled treninga snage, veslanja i telesnih mera. Statička aplikacija na GitHub Pages; Hevy ostaje alat za beleženje treninga, a Google Sheets glavni izvor istorije.

## Pregled i dnevnik

Početni ekran prikazuje izabrani period, poslednji trening, radni obim i tempo svih zabeleženih veslačkih deonica. Podrazumevani period je poslednjih 30 kalendarskih dana, uključujući današnji. Jedan filter važi za pregled, grafikone, veslanje, raspodelu po mišićima i dnevnik. Lični rekordi i detalji vežbe eksplicitno koriste celu istoriju.

- **Detalji / Uporedi:** čitljive serije, zagrevanja, opterećenje, ponavljanja, vremena, RPE i superserije. Poređenje prvo traži prethodni trening istog naslova, a zatim prethodnu pojavu iste vežbe. Razlika u obimu nije tvrdnja o ukupnom napretku.
- **Vežbe u fokusu:** smislen početni izbor, pretraga vežbi i omiljene sačuvane na uređaju. Detalji pokazuju poslednje i prethodne serije i najveću zabeleženu radnu kilažu; ne predstavljaju procenu 1RM.
- **Dnevnik:** pretraga, tip treninga iz stvarnih metrika, grupisanje po mesecima i po 20 treninga uz „Učitaj još“.
- **Mere:** poseban odeljak. Zaglavlje koristi poslednju zabeleženu težinu sa datumom, ne statičku masu ili tvrdnju o zdravstvenom stanju. Grafikon se pojavljuje tek od dva merenja.

## Dodavanje treninga

Na telefonu: Hevy → Share kao tekst → kopiraj → **Dodaj trening** → nalepi → proveri pregled → **Sačuvaj treninge**. Podržani su engleski datumi sa vremenom `16:40` ili `4:40pm`, serije u kg, ponavljanja, kilometri i trajanje. Za kompletnu istoriju izaberi Hevy `.csv`, do 10 MB.

Pregled ništa ne čuva niti šalje. Prikazuje broj ulaznih i prepoznatih serija, treninge, vežbe i moguće zamene. Neprepoznata serija, neispravan broj, datum ili nepotpun CSV **zaustavljaju uvoz**, umesto da tiho sačuvaju samo prepoznati deo. Hevy nula ponavljanja je dozvoljena vrednost, ne greška celog izvoza.

**Isti datum i naziv zamenjuju ceo postojeći trening**, ne dopunjavaju serije. Za zamene je potrebna izričita potvrda poljem u pregledu. Pre zamene čuva se jedna lokalna kopija prethodnog dnevnika, dostupna u izvozu. Sledeći uvoz sa zamenama menja tu rotirajuću kopiju. Dve istoimene sesije istog dana još nemaju zaseban stabilni identifikator.

## Čuvanje i potvrda tabele

Novi ili zamenjeni trening prvo ulazi u trajni lokalni red upisa. I telesne mere koriste isti mehanizam. Razlikuju se:

1. **Samo na uređaju:** lokalno sačuvano, nije poslato u tabelu.
2. **Čeka potvrdu tabele:** formular je poslat, ali to samo po sebi nije dokaz uspešnog upisa.
3. **Potvrđeno:** aplikacija je pročitala iste serije i dostupne metapodatke iz objavljenog CSV-a. Unos tada izlazi iz reda.
4. **Greška slanja:** lokalni podaci ostaju dostupni za ponovni pokušaj.

Nepotvrđeni podaci ne ističu posle 15 minuta i stariji CSV ih ne prepisuje, ni posle ponovnog otvaranja stranice. Dugme **Proveri / pokušaj ponovo** najpre proverava tabelu, pa tek onda šalje preostale unose. Nema automatskog ponovnog slanja pri otvaranju aplikacije. Stariji paralelni mrežni odgovori ne mogu da pregaze noviji odgovor.

**Sinhronizuj Sheets** čita treninge i mere. Objavljeni Google CSV može kasniti nekoliko minuta. Ako se upis ne potvrđuje, proveri tabelu, deployment i adresu za upis; nemoj pretpostaviti da samo čekanje znači uspeh. Skriveni formular i dalje ne vraća čitljiv odgovor Apps Script-a, pa potvrda zavisi od vraćenog CSV-a. `/exec` adresa se pamti samo u ovom pregledaču, ne u javnom kodu ili rezervnoj kopiji.

Lokalna trajnost zavisi od čuvanja podataka pregledača. Brisanje podataka sajta, privatna sesija, drugi uređaj ili popunjena kvota nisu zamena za rezervnu kopiju. Ako trajno lokalno čuvanje novog unosa ne uspe, upis se zaustavlja pre slanja.

## Izvoz i vraćanje

U **Dnevnik → Izvoz i rezervna kopija**:

- **JSON kopija:** svi lokalno učitani treninzi, telesne mere i stanje nepotvrđenih upisa, nezavisno od perioda.
- **CSV izvoz:** sve serije, svih 15 kolona, bez obzira na filter. Beleške koje mogu biti protumačene kao spreadsheet formule dobijaju zaštitni apostrof. Za potpuno verno vraćanje i mere koristi JSON.
- **Kopija pre poslednjeg uvoza:** preuzimanje prethodne lokalne verzije dnevnika, ako je na tom uređaju bilo zamene.
- **Vrati JSON:** validacija, sažetak i potvrda pre lokalnog spajanja. Postojeći isti datum/naziv se zamenjuje, a ostali treninzi ostaju. Pre vraćanja čuva se lokalna prethodna kopija. Vraćeni treninzi i mere ulaze kao „samo na uređaju“; **ništa se automatski ne šalje u Sheets**. Za nameran upis koristi „Proveri / pokušaj ponovo“.

JSON format je verzionisan: `{version:1,date:"ISO timestamp",data:{workouts:[],bodyLog:[]},pending:[]}`. Povratak ne zadržava staru tvrdnju da je unos potvrđen: vraćeni unosi ponovo čekaju proveru.

## Značenje metrika

- Radne serije isključuju serije eksplicitno označene `warmup`. Neoznačena deonica se ne proglašava zagrevanjem na osnovu pretpostavke. Svaka vežba u mišićnoj analitici ide u jednu primarnu grupu; sekundarni mišići se ne sabiraju dodatno. Kardio i mobilnost su odvojene grupe.
- Obim na sažetim karticama koristi tačno upisano opterećenje × ponavljanja, bez udvostručavanja bučica i bez nagađanja telesne mase. Postojeći analitički grafikoni za neasistirani zgib bez kilaže koriste poslednju telesnu meru do datuma treninga, kada postoji; to je označeno uz grafikone. Tonaža nije ocena kvaliteta treninga.
- Rekord na 500 m koristi stvarne deonice od 500 m, ne nekadašnji opseg 450–550 m. Tempo sa drugih distanci je preračunati `/500 m`, ne rekord na preveslanih 500 m.
- Numeričko poređenje 500 m protokola zahteva jednak broj stvarnih intervala i jednake eksplicitne beleške o pauzama. Nepoznate pauze nisu dokaz istih uslova.
- Vati iz tempa su **izračunata prosečna snaga intervala**, ne vršna snaga zaveslaja. `kcal/h` je procena. Projekcija 2000 m pretpostavlja održavanje tempa bez odmora, nije prognoza rezultata. Damper nije mera intenziteta; drag faktor nije izmišljen iz Hevy teksta.
- Tehnički vodiči su odvojene lične i istorijske beleške, ne automatska procena trenutnog zdravlja ili zamena za stručni pregled.

## Podaci i privatnost

Posle migracije 3. decembra 2026. aktivna tabela sadrži **376 treninga i 7.340 serija**, od 17. marta 2023. do 2. decembra 2026. Pri otvaranju se čita objavljeni CSV taba `gid=0`. Tab `Mera` čuva telesne mere. Stari sadržaj ostaje u skrivenom `Backup_pre_Hevy_20261203`; provereni uvoz u skrivenom `Import_Hevy_20261203`. Ti tabovi nisu aktivni izvor. Migracija nije menjala `Mera`.

Istorija treninga nije ugrađena u trenutni HTML. `localStorage` je keš i red lokalnih upisa, ne novi javni izvor. Uklanjanje hardkodovane istorije iz aktuelnog koda ne briše istoriju ranijih Git commitova. **Repozitorijum i objavljeni CSV su i dalje javni.**

Uređivanje/brisanje pojedinačnih treninga i automatsko prenošenje brisanja između uređaja nisu dodati. Postojeće spajanje čuva lokalne treninge koji nedostaju u tabeli; ručno brisanje reda iz Sheets-a nije pouzdan način brisanja sa svih uređaja. Za to je potrebna jasna identifikacija treninga i potvrđen serverski protokol, a ne samo uklanjanje kartice iz interfejsa.

## Apps Script i metapodaci

Prvih devet kolona ostaje kompatibilno:

```text
Date, Workout, Exercise, Set, Weight_kg, Reps,
Distance_km, Duration_sec, Notes
```

Dodatne kolone:

```text
Workout_notes, Start_time, End_time, Set_type, RPE, Superset_id
```

Migracija je direktno upisala i proverila svih 15 kolona. Za očuvanje metapodataka pri budućim upisima postojeći deployment treba da koristi [`google-apps-script/Code.gs`](google-apps-script/Code.gs):

1. **Extensions → Apps Script:** zameni kod sadržajem `Code.gs`.
2. **Deploy → Manage deployments → olovka → Version: New version → Deploy**.
3. Zadrži postojeći deployment i `/exec` adresu.

Ovaj paket menja frontend; ne objavljuje novu verziju tvog Apps Script-a. GitHub commit sam ne menja taj deployment. Ako je prethodno ažuriranje već urađeno, ne treba ga ponavljati zbog samih promena interfejsa. Stara devetokolonska skripta ne čuva proširene metapodatke; nemoj kroz nju ponovo slati kompletnu istoriju.

Skripta validira podatke pre zamene i čuva dostupne metapodatke pri tekstualnom reimportu, ali **ne uvodi autentifikaciju**. Privatnost `/exec` adrese nije zamena za autorizaciju vlasnika. Za javni pregled sa zaštićenim upisom ili potpuno privatno čitanje potrebna je posebna promena pristupa; tajna ne sme biti dodata u javni HTML.

## Kod i testovi

Aplikacija ostaje bez framework-a i build koraka. Novi delovi su izdvojeni u `analytics.js`, `data-tools.js`, `sync-queue.js`, `workout-ui.js` i `enhancements.js`, uz dva mala stilska fajla. Postojeći parser, Sheets adapter i grafikoni ostaju u `index.html`.

Node.js 18 ili noviji, bez dodatnih paketa:

```sh
node --test tests/*.test.cjs
```

Testovi koriste samo sintetičke primere, bez stvarne istorije ili mrežnih poziva: Hevy datumi, detaljna validacija, JSON/CSV povratak, metrike, pauze, lokalni red, kvota, oporavak, nepotvrđeni upisi, validacija pre potvrde i odgovori pristigli pogrešnim redom. Apps Script testovi koriste simuliranu tabelu. Testovi interfejsa na 1440 px i 390 px rađeni su odvojeno, sa blokiranim zahtevima za upis.
