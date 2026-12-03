# Moji treninzi

Lični pregled treninga snage, veslanja i telesnih mera. Strana je statička i objavljuje se preko GitHub Pages.

## Podaci

Google Sheets je glavni izvor treninga. Istorija treninga nije ugrađena u HTML; `localStorage` služi kao keš na konkretnom uređaju i za nove lokalne unose. Pri otvaranju se čita objavljeni CSV taba `gid=0`. Tab `Mera` čuva telesne mere.

Posle migracije 3. decembra 2026. aktivna tabela sadrži 376 treninga i 7.340 serija, od 17. marta 2023. do 2. decembra 2026. Stari sadržaj taba sačuvan je u skrivenom tabu `Backup_pre_Hevy_20261203`; provereni uvoz je u skrivenom `Import_Hevy_20261203`. Ovi tabovi nisu aktivni izvor za stranicu. Migracija nije menjala tab `Mera`.

Uklanjanje hardkodovane istorije iz trenutne verzije ne uklanja podatke iz prethodnih Git commitova. Repozitorijum i objavljeni CSV su javni; ne čuvati tajne ili podatke koje ne želite javno da objavite.

## Dodavanje treninga

Na telefonu: u Hevy-ju podelite trening kao tekst, kopirajte ga i nalepite u „Uvezi Hevy / CSV“. Podržani su engleski datumi sa vremenom `16:40` ili `4:40pm`, serije u kg, ponavljanja, kilometri i trajanje.

Za kompletnu istoriju: u istom prozoru izaberite Hevy `.csv` datoteku, do 10 MB. Datoteka se prvo čita samo u pregledaču; pregled pokazuje naziv datoteke, broj treninga i broj serija. Tek „Ubaci i osveži“ čuva podatke lokalno i šalje ih u Sheets ako je na tom uređaju sačuvana Apps Script `/exec` adresa.

**Isti datum i naziv treninga zamenjuju postojeći trening**, umesto da dodaju serije na njega. Proverite da je uvoz kompletan. Dve istoimene sesije istog dana još nemaju zaseban stabilni identifikator.

Slanje formulara nije potvrda uspešnog upisa. Interfejs to sada eksplicitno navodi. Objavljeni Google CSV može kasniti; status „Pročitano iz Sheets-a“ označava uspešno čitanje, a ne potvrdu upravo poslatog zahteva. Neprepoznate pojedinačne serije još mogu biti preskočene; sažetak broja serija nije zamena za proveru detalja.

## Apps Script i metapodaci

Prvih devet kolona ostaje kompatibilno sa ranijim kodom:

```text
Date, Workout, Exercise, Set, Weight_kg, Reps,
Distance_km, Duration_sec, Notes
```

Dodatne kolone čuvaju podatke iz Hevy CSV-a:

```text
Workout_notes, Start_time, End_time, Set_type, RPE, Superset_id
```

Jednokratna migracija već je direktno upisala i proverila svih 15 kolona. **Za očuvanje tih dodatnih kolona pri budućem uvozu treba ažurirati postojeći Apps Script deployment:**

1. U Google tabeli otvorite **Extensions → Apps Script**.
2. Zamenite sadržaj fajla kodom iz [`google-apps-script/Code.gs`](google-apps-script/Code.gs).
3. Otvorite **Deploy → Manage deployments → olovka → Version: New version → Deploy**.
4. Zadržite postojeći deployment i `/exec` adresu; nema potrebe za novim podešavanjem adrese na uređajima.

GitHub commit sam ne menja kod već objavljenog Apps Script web app-a. Stara devetokolonska verzija i dalje upisuje osnovne serije, ali pri ponovnom uvozu ne čuva proširene metapodatke. Nemojte ponovo slati kompletnu istoriju kroz stari deployment ako želite da zadržite te metapodatke.

Nova skripta nadograđuje devetokolonsko zaglavlje na mestu, proverava redove pre zamene, čuva ranije metapodatke kada ih tekstualni unos nema, proširuje kapacitet taba i grupiše brisanje starih redova. Ne uvodi autentifikaciju; postojeća `/exec` adresa mora ostati privatna. Za potpuno privatno čitanje treba promeniti model javno objavljenog CSV-a.

## Testovi

Node.js 18 ili noviji, bez dodatnih paketa:

```sh
node --test tests/parser.test.cjs
node tests/apps-script.test.cjs
```

Testovi koriste samo sintetičke primere, ne stvarnu istoriju treninga. Apps Script testovi simuliraju tabelu i proveravaju kompatibilnost zaglavlja, čuvanje metapodataka, odbijanje neispravnih redova, pad upisa, veliki uvoz i ponašanje taba `Mera`.
