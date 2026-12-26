# Centrum domu

Domowe centrum dowodzenia: co jest zaległe, co wypada wkrótce, kiedy wywóz śmieci,
jakie części dokupić, kiedy przegląd auta i wizyta u lekarza, kto komu ile oddaje.
Działa jako dodatek do Home Assistanta albo samodzielnie na dowolnym komputerze.

- **Dziś**: zaległe i nadchodzące zadania, części do kupienia, najbliższe 7 dni z kalendarza,
  dzisiejsze (lub najbliższe) lekcje, najbliższe terminy wywozu śmieci,
  pogoda z Home Assistanta i baner „Jutro: plastik”, duży od 17:00 w przeddzień i do 12:00 w dniu wywozu.
- **Kalendarz**: widok miesiąca łączący kalendarz rodzinny (iCloud lub Google) z terminami zadań i wywozu śmieci.
- **Zadania**: powtarzalne prace (co 6 tygodni, co rok, co 15 000 km, co nastąpi pierwsze) i jednorazowe przypomnienia.
- **Listy**: rzeczy do zabrania na wyjazd. Każdy domownik dopisuje i odhacza ze swojego telefonu, a zmiany widać
  u innych po kilku sekundach. Nową listę można zacząć od gotowej albo od kopii poprzedniej; na 14 dni przed wyjazdem
  pokazuje się też na ekranie „Dziś”.
- **Samochody**: dla każdego auta numer rejestracyjny, przebieg, data następnego badania technicznego
  i przegląd według daty albo przebiegu.
- **Ogród**: zadania ogrodowe z szybkim dodawaniem typowych prac (koszenie, podlewanie, nawożenie, żywopłot, zazimowanie…).
- **Zdrowie**: wizyty, szczepienia i badania dla każdego domownika, z filtrem po osobie,
  gotowymi wzorami (stomatolog co 6 miesięcy, okulista co rok, szczepienie na grypę…) i historią.
- **Plan lekcji**: lekcje i zajęcia dodatkowe z godzinami osobno dla każdego dnia, wpisane lub wklejone jako zwykły tekst,
  z zaznaczonym tym, co trwa teraz, i zdjęciem planu z telefonu. W ferie, przerwy (wpisane z datami) i święta państwowe
  (panel zna je sam) plan nie pokazuje zajęć.
- **Rzeczy**: samochód, dom, ekspres… każda z własnymi zadaniami, częściami, przebiegiem i historią.
- **Części**: materiały eksploatacyjne ze wskaźnikiem zużycia, zapasem i listą zakupów.
- **Rozliczenia**: wspólne wydatki dwóch osób (po połowie albo w całości za drugą), bieżące saldo i zapis zwrotu.
- **Ustawienia**: nazwa domu, imiona do rozliczeń, waluta, format dat, adres do harmonogramu śmieci, kalendarze.

Zakładka **Wydatki** (koszty według miesięcy, kategorii i rzeczy, eksport CSV, plik budżetu) jest na razie
wyłączona (`SPENDING_ENABLED = false` w `public/app.js`). Koszty nadal się zapisują i widać je w historii każdej rzeczy.

Bez zależności: wbudowany w Node SQLite i czysty JavaScript w przeglądarce.

## Railway (serwer w internecie)

1. railway.com → New Project → **Deploy from GitHub repo** → `michaole/centrum-domu`.
2. Ustawienia usługi → **Root Directory**: `command_center` (Railway użyje `Dockerfile` i `railway.json`).
3. **Variables**: `CC_PASSWORD` = hasło do aplikacji (obowiązkowo w internecie).
4. **Volume** podpięty pod `/data`: tam jest baza; bez niego dane znikną przy wdrożeniu.
5. Networking → **Generate Domain**.

Każdy `git push` na `main` wdraża nową wersję. Logowanie pamięta urządzenie przez rok;
zmiana `CC_PASSWORD` wylogowuje wszystkich.

## Home Assistant (dodatek)

1. Ustawienia → Dodatki → Sklep z dodatkami → ⋮ → **Repozytoria** → dodaj
   `https://github.com/michaole/centrum-domu` (repozytorium musi być publiczne).
2. Zainstaluj **Centrum domu**, włącz „Pokaż na pasku bocznym” i uruchom.

Od wersji 0.6.0 panel widzą wszystkie konta w Home Assistancie, nie tylko administratorzy
(`panel_admin: false`): cały, razem ze Zdrowiem, Rozliczeniami i Ustawieniami.

Dane trzymane są w katalogu `/data` dodatku i trafiają do kopii zapasowych Home Assistanta.

### Stan urządzeń z Home Assistanta

Ekran „Dziś” może pokazywać kafelki ze stanem wybranych encji HA (np. `cover.brama_garazowa`):
kolor, stan i czas od ostatniej zmiany, odświeżane co 15 sekund. Tylko odczyt, bez sterowania.
Encje wybierasz w Ustawienia → Home Assistant, tam też możesz nadać kafelkowi własną nazwę.
Brama garażowa z techniczną nazwą w HA (np. „Door 1”) pokazuje się od razu jako „Brama garażowa”.

- **Dodatek HA:** połączenie działa samo (`homeassistant_api: true`), od wersji 0.3.0.
- **Railway / inny serwer:** ustaw zmienne `HA_URL` (np. `https://xxxx.ui.nabu.casa`) i `HA_TOKEN`
  (Profil → Bezpieczeństwo → Tokeny długoterminowe). Token daje pełny dostęp do HA, trzymaj go tylko w zmiennych.

### Pogoda

Ekran „Dziś” pokazuje pogodę teraz, dziś i jutro z encji `weather.*` w HA. Panel bierze pierwszą znalezioną;
inną wybierzesz w Ustawienia → Home Assistant. Odświeża się co 10 minut.

### Jakość powietrza

Kafelek „Powietrze” na ekranie „Dziś” i na ścianie pokazuje klasę według polskiego indeksu dla pyłów PM2.5 i PM10
oraz podpowiedź, czy wietrzyć i do której (albo od której) godziny. Źródło wybierasz w Ustawienia → Home Assistant:

- **Prognoza dla położenia domu** (domyślnie): model CAMS przez [Open-Meteo](https://open-meteo.com/en/docs/air-quality-api),
  bez klucza, odświeżany co godzinę. Panel bierze położenie domu z HA i wysyła je do Open-Meteo zaokrąglone do 0,1°
  (około 10 km). Prognoza opisuje okolicę, więc dymu z komina sąsiada nie zobaczy.
- **Czujnik PM2.5 z HA**: pomiar z najbliższej stacji, np. z integracji Airly albo GIOŚ. Gdy czujnik milczy, wraca prognoza.
- **Nie pokazuj**: kafelek znika i panel o nic nie pyta.

### Ekran na ścianę

Przycisk **Tryb na ścianę** na ekranie „Dziś” włącza duże kafelki bez przewijania (adres `#/wall`):
najbliższe 7 dni z kalendarza (od dziś), plan dziecka na dziś (po ostatnich zajęciach na jutro) i sprawy
wymagające uwagi. Nad nimi panel odlicza dni do ferii i wakacji (z dni wolnych w planie lekcji) oraz do urodzin
i wyjazdów wpisanych w Ustawieniach → Ekran na ścianę → Odliczanie, np. `3.05 Urodziny Oli` (co rok) albo
`12.07.2027 Wyjazd nad morze`. Urządzenie zapamiętuje ten tryb. Nocą (domyślnie 22:00–6:00, godziny w Ustawieniach) ekran jest przyciemniony, a dotknięcie
rozjaśnia go na minutę. Po aktualizacji panelu ekran odświeża się sam. „Pełny panel” w rogu wyłącza tryb.

Na iPadzie bez paska bocznego HA: w dodatku → Konfiguracja → Sieć wpisz port `4300`, otwórz w Safari
`http://<adres HA>:4300/#/wall` i wybierz Udostępnij → „Do ekranu początkowego”. Port nie ma hasła, więc
używaj go tylko w sieci domowej. Żeby ekran nie gasł: Ustawienia → Ekran i jasność → Autoblokada → Nigdy.

### Czujniki i powiadomienia

Dodatek udostępnia `GET /api/summary`. Nazwę hosta dodatku znajdziesz na jego stronie
w HA (np. `xxxxxxxx-centrum-domu`, a dla dodatku lokalnego `local-centrum-domu`).

```yaml
# configuration.yaml
rest:
  - resource: http://local-centrum-domu:4300/api/summary
    scan_interval: 300
    sensor:
      - name: Centrum domu zaległe
        unique_id: centrum_domu_zalegle
        value_template: "{{ value_json.overdue }}"
        json_attributes: [next, attention, parts_to_buy]
      - name: Centrum domu wkrótce
        unique_id: centrum_domu_wkrotce
        value_template: "{{ value_json.due_soon }}"
```

```yaml
# automations.yaml
- alias: Centrum domu, poranne przypomnienie
  triggers:
    - trigger: time
      at: "08:00:00"
  conditions:
    - condition: numeric_state
      entity_id: sensor.centrum_domu_zalegle
      above: 0
  actions:
    - action: notify.mobile_app_twoj_telefon
      data:
        title: "Zaległe w domu: {{ states('sensor.centrum_domu_zalegle') }}"
        message: >-
          {{ state_attr('sensor.centrum_domu_zalegle', 'attention')
             | map(attribute='title') | join(', ') }}
```

## Uruchomienie bez Home Assistanta

Wymaga Node 22.13 lub nowszego (zalecany 24).

```sh
cd command_center
npm start            # http://localhost:4300
npm run dev          # restart po zmianach w plikach
npm test
```

| Zmienna       | Domyślnie                | Do czego                                   |
| ------------- | ------------------------ | ------------------------------------------ |
| `PORT`        | `4300`                   | Port                                       |
| `HOST`        | _(wszystkie adresy)_     | `127.0.0.1` = dostęp tylko z tego komputera |
| `DB_FILE`     | `data/command-center.db` | Plik bazy SQLite                           |
| `CC_PASSWORD` | _(brak)_                 | Wymagaj hasła (ekran logowania)            |
| `HA_URL`, `HA_TOKEN` | _(brak)_         | Kafelki HA poza dodatkiem (adres i token)  |
| `TZ`          | `Europe/Warsaw` (Docker) | Strefa czasowa, od niej zależy „dziś”      |

Bez `CC_PASSWORD` aplikacja nie ma logowania i jest przeznaczona do zaufanej sieci domowej.

## Podłączanie

**Kalendarz Apple (iCloud)**: Kalendarz → prawy przycisk na kalendarzu → „Udostępnij kalendarz…” →
„Kalendarz publiczny” → skopiuj adres `webcal://…` i wklej w Ustawienia → Kalendarze.

**Kalendarz Google**: Ustawienia kalendarza → „Integrowanie kalendarza” → „Tajny adres w formacie iCal”.

**Wywóz śmieci (Ecoharmonogram)**: Ustawienia → Wywóz śmieci → miejscowość, ulica i numer domu
(gmina tylko, gdy jest kilka miejscowości o tej nazwie). Terminy pobierane są z ecoharmonogram.pl,
z którego korzysta wiele gmin, i odświeżane co 6 godzin.

**Plan lekcji**: Plan lekcji → Wpisz plan (godziny dzwonków raz, przedmioty na każdy dzień).
Zdjęcie planu z telefonu jest zmniejszane przed wysłaniem i trzymane razem z bazą.

**Plik budżetu** (gdy zakładka Wydatki jest włączona): Ustawienia → Plik budżetu. Każdy koszt dopisuje wiersz do pliku CSV
(`Data, Kategoria, Opis, Kwota, Waluta, Rzecz`).

## Struktura

```
repository.yaml               repozytorium dodatków Home Assistanta
command_center/
  config.yaml, Dockerfile     dodatek HA / obraz Dockera
  server.js                   serwer HTTP i API
  lib/                        baza, logika zadań i części, iCal, Ecoharmonogram, CSV budżetu, logowanie
  shared/schedule.js          terminy i statusy (serwer + przeglądarka)
  shared/packing.js           gotowe listy na wyjazd (serwer + przeglądarka)
  public/                     aplikacja webowa
  test/                       testy node:test
```
