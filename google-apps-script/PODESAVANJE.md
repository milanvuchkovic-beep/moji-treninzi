# Uključi zaštićen upis i izmene između uređaja

Nova stranica može lokalno da uređuje treninge i koristi korpu. **Za slanje tih izmena u tabelu potrebna je nova verzija Apps Script-a. GitHub objava ne ažurira tu skriptu automatski.** Stara skripta nema zaštitu vlasničkim ključem; nova stranica joj neće slati izmene kroz stari protokol.

## Jednom u Google tabeli

1. Otvori svoju **Baza Treninga** tabelu, pa **Extensions → Apps Script**. Otvori postojeći `Code.gs`, zameni ceo njegov sadržaj kodom iz ovog repozitorijuma: [`Code.gs`](Code.gs), pa sačuvaj. Ne pravi novu tabelu niti novi tab umesto `Sheet1`.
2. Na vrhu editora iz padajuće liste funkcija izaberi **`setupTracker`**, pa **Run**. Ako Google zatraži autorizaciju, prijavi se kao vlasnik tabele i pregledaj tražene dozvole. Ova funkcija prvo pravi skrivenu rezervnu kopiju, zatim proširuje zaglavlje `Sheet1` sa 15 na 22 kolone. Postojećih 7.340 serija ne prepisuje. `Mera` ostaje isti tab.
3. U **Execution log** videćeš poruku `Private owner write key ...` sa novim ključem. Kopiraj ceo ključ i sačuvaj ga privatno. Ne stavljaj ga u GitHub, URL, beleške treninga niti javni screenshot. U podešavanjima skripte čuva se samo njegov hash. Ključ se ispisuje samo kada se prvi put pravi.
4. Otvori **Deploy → Manage deployments**, klikni olovku za postojeći web-app deployment, izaberi **Version: New version**, pa **Deploy**. Zadrži postojeću `/exec` adresu, **Execute as: Me** i pristup **Anyone**. Javni pristup ovom endpointu ne daje pravo upisa bez ključa: GET samo proverava verziju/potvrdu, a svaki POST zahteva ključ.

Ako `setupTracker` kaže da helper mora pokrenuti vlasnik, proveri da li si u Google nalogu koji zaista poseduje tabelu. Funkciju ne pokreće web stranica: namerno se pokreće ručno iz editora. Ponovno pokretanje ne pravi novi ključ i ne menja postojeće serije ako je proširenje već urađeno.

## Na telefonu i računaru

Na svakom svom pregledaču otvori **Dnevnik → Podešavanja upisa**. Nalepi postojeću `/exec` adresu i vlasnički ključ, pa klikni **Sačuvaj ključ**. Opcija **Zapamti ključ na ovom uređaju** je podrazumevano isključena: bez nje ključ ostaje samo u trenutnoj sesiji pregledača. Uključi je samo na svom uređaju.

Klikni **Proveri verziju skripte**. Očekivana poruka je da je protokol 2 dostupan i upis zaštićen. Ova provera ništa ne upisuje i sama ne potvrđuje da si uneo tačan ključ. Za ranije lokalne izmene koristi **Proveri / pošalji izmene**; za stare lokalne Hevy unose koristi **Proveri / pokušaj ponovo**.

Ne šalji kompletnu istoriju radi aktivacije. Već je u tabeli. Ako trenutno nemaš nijednu lokalnu izmenu, nema potrebe slati bilo šta.

## Šta možeš da menjaš

Otvori **Detalji → Uredi trening**. Menjaju se naziv, datum, početak/kraj, beleške, vežbe i serije, uključujući kg, ponavljanja, km, sekunde, tip, RPE i superseriju. Pri promeni datuma proveri i datume u početku/kraju ako su upisani punim datumom. Stabilni ID ostaje isti i nakon preimenovanja ili promene datuma.

**U korpu** traži potvrdu za konkretan trening. Dok zahtev nije poslat, **Vrati** poništava samo lokalno brisanje. Posle serverske potvrde vraćanje je nova revizija u tabeli. Na drugom uređaju koristi **Sinhronizuj Sheets**; objavljeni Google CSV može kasniti nekoliko minuta.

Bez ključa ili nove skripte izmena ostaje jasno označena kao lokalna. Otvaranje stranice nikada automatski ne šalje red izmena. Zatvaranje ili ponovno učitavanje ne briše nepotvrđenu izmenu.

## Ako se pojavi konflikt ili nema potvrde

Konflikt znači da je drugi uređaj već promenio istu reviziju treninga. Lokalni nacrt se ne šalje ponovo kao prisilno prepisivanje. U **Pregled izmena** vidiš sačuvani nacrt; osveži tabelu i, kad je novija verzija zaista pročitana, možeš izričito odbaciti lokalni nacrt. Zatim otvori novu verziju i ponovo unesi željene izmene.

Ako je zahtev poslat, a potvrda nije stigla, ishod je **nepoznat**, ne „uspešno sačuvano”. Prvo koristi proveru/ponovni pokušaj. Svaka izmena ima sačuvan ID operacije: isti ponovljen zahtev ne dodaje novu kopiju. Podudaranje tog ID-ja sa potpunom revizijom iz CSV-a takođe može potvrditi upis. Ako potvrda i dalje ne stiže, proveri vezu, novu verziju deployment-a i ceo ključ. Pogrešan ključ ne menja tabelu.

Ako izgubiš ključ, u Apps Script editoru ručno pokreni **`rotateTrackerWriteKey`** i preuzmi novi iz privatnog log-a. Stari odmah prestaje da važi; novi unesi na svojim uređajima. Rotacija ne menja treninge. Ne moraš ponovo da pokrećeš migraciju Hevy istorije.

## Rezervne kopije i privatnost

Pre izmene se pravi jedna rotirajuća lokalna kopija, dostupna u **Izvoz i rezervna kopija → Kopija pre poslednjeg uvoza**. Dugme je isto i za kopiju pre uređivanja/korpe. Za dugotrajan oporavak preuzmi JSON: sadrži podatke, korpu, revizije i sačuvane operacije, ali ne sadrži vlasnički ključ niti `/exec` adresu. Vraćanje JSON-a je lokalno i ništa automatski ne šalje. Novija potvrđena revizija se ne spušta na stariju iz kopije.

**Pregled, repozitorijum i objavljeni CSV ostaju javni. Korpa nije trajno brisanje sa interneta:** stare revizije i serije ostaju u tabeli radi oporavka. Skrivena rezervna kopija nije zamena za kontrolu pristupa. Za potpuno privatne treninge potrebno je posebno promeniti način čitanja i objavljivanje podataka; ovaj paket štiti upis, ne skriva već javnu istoriju.
