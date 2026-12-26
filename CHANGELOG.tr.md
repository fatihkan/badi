# Degisiklik Gunlugu

> **Dil / Language:** [English](CHANGELOG.md) · **Turkce**

Bu proje [Keep a Changelog](https://keepachangelog.com/tr/1.0.0/) formatini ve [Semantik Versiyonlama](https://semver.org/lang/tr/) standardini takip eder.

## [Unreleased]

## [1.39.0] - 2026-12-26

**Yukseltmeden sonra, var olan her projede bir kez yapilacaklar:**

1. `badi update` calistirin, sonra yeni bir Claude Code oturumu acin. Asagidaki
   hook tarafi duzeltmeleri bir projeye yalnizca bu yolla ulasir; yapilana kadar
   `badi doctor` basarisiz olur. `update` bir symlink adi verirse oraya gercek
   bir dizin ya da dosya koyup yeniden calistirin.
2. `update`, gonderilenlerden farkli olanlarin sayisiyla "Not updated:" yazarsa
   slash komutlarini ve ajanlari yenileyin. Duz update projede zaten bulunan
   dosyalari korur; bu surumun once soran ve sir degerlerini raporlara yazmayan
   prompt'lari bu yuzden onunla gelmez. **Once kendi duzenlemelerinizi commit
   edin ya da kopyalayin**, sonra `update`'in yazdigi komutu calistirin:
   `badi update --force --harness <id>`. Bu komut yalnizca ilgili araclari
   kapsar; `--harness` olmadan `badi update --force` ayni isi projede kurulu her
   arac icin yapar. `--dry-run` ile ikisi de yalnizca ne yapacagini gosterir. Bir
   dizinde yalnizca badi'nin gonderdigi dosyalar degistirilir:
   - Claude Code: kopyasi saklanmadan `.claude/commands`,
     `.claude/commands-vault`, `.claude/agents`, `.claude/skills-vault`,
     `.claude/references` ve `.claude/command-index.md`; kopyasi saklandiktan
     sonra `.claude/settings.json`, `CLAUDE.md` ve `.claude/hooks` icindeki
     degisen script'ler.
   - Qwen Code: kopyasi saklanmadan `.qwen/commands`, `.qwen/agents`,
     `.claude/skills/README.md` ve Claude Code icin kopyasiz diye sayilanlarin
     hepsi; kopyasi saklandiktan sonra `.qwen/settings.json`, `QWEN.md`,
     `.claude/settings.json` ve `.claude/hooks` icindeki degisen script'ler.
   - Diger araclar, her zaman kopyasiz: `.cursor/commands` ve
     `.cursor/rules/badi-main.mdc` (Cursor), `GEMINI.md` (Gemini CLI),
     `.windsurfrules` (Windsurf), `AGENTS.md` (AGENTS.md). badi bir kaynak
     checkout'undan calisiyorsa `.cursor/mcp.json` ve `.gemini/settings.json` da.

   Kopyalar `.claude/backups/hooks-before-update-<tarih>-<saat>/` altina gider;
   `.claude` dizini olmayan bir projede kopya alinmaz. Ayar dosyalarindaki,
   `CLAUDE.md`'deki ve `QWEN.md`'deki kendi girdilerinizi sonra geri koyun.
   Hafiza, knowledge base, `workspace/`, plugin'ler, etkin skill'ler ve kendi
   adlarinizi tasiyan dosyalar kalir.
3. Onayli kalmasi gereken her plan icin `badi plan approve <slug>` komutunu
   yeniden calistirin. Onceki surumle verilen onaylar pending okunur.
4. Kurulu her watcher icin `badi agent install <name>` komutunu yeniden
   calistirin. O zamana kadar zamanlanmis calismalari sabitsizdir
   (`badi agent list` bunlari isaretler). Shell check'i olan bir watcher,
   terminal yokken `--yes` ister.

### Security

- **Watcher raporlari `.claude/workspace/watcher-reports/` altina hapsedildi.**
  Watcher dosyasindaki `report_to` hicbir sinir olmadan cozuluyor, sonra
  olusturulup sonuna ekleniyordu; eklenen satirlar watcher'in kendi metnini
  tasiyor. Watcher dosyasi klonlanan bir repoyla gelebildigi icin bu alan
  kullanicinin yazabildigi herhangi bir dosyaya ekleme yapabiliyordu: `..` ile
  proje disina, ya da proje icinde git hook'larina, hook script'lerine,
  `CLAUDE.md`'ye veya ajan prompt'larina. Raporlar artik rapor dizini altinda
  `.md` dosyasi olmak zorunda. Kural watcher yuklenirken ve her okuma/yazmadan
  once tekrar kontrol ediliyor. **Davranis degisikligi:** `report_to`'su baska
  yeri gosteren watcher artik yuklenmiyor.
- **`badi agent install` TTY yokken shell watcher'i onaysiz kaydetmiyor.** y/N
  sorusu yalnizca stdin TTY iken soruluyordu; script ya da kodlama ajani keyfi
  bir komutu soru ve flag olmadan zamanlayiciya kaydedebiliyordu. TTY yoksa
  komut artik `--yes` verilmedikce exit 1 ile cikiyor.
- **Guard hook'lari ayni tehlikeli komutlarin daha cok yazilisini
  reddediyor.** `guard-bash` ve `branch-guard` ham komut metninde duzenli
  ifade ariyordu; baska bir yazilis aradan geciyordu. O kurallar degismedi ve
  hala once calisiyor; reddettikleri reddedilmeye devam ediyor, tirnak ve yorum
  icinde de, `guard-bash`'te here-document icinde de. Ikinci bir asama artik
  bunlardan gecen komutu bir shell gibi okuyor (tirnaklar, substitution'lar,
  pipeline'lar, `sudo` ve `env` gibi on ekler, ayni komutta atanan
  degiskenler, calisma dizini) ve yalnizca daha fazlasini reddedebiliyor.
  **Davranis degisikligi**, yeni reddedilenler:
  - hedefi ne olursa olsun, proje icinde de, baska yazilislarla zorla
    ozyinelemeli silme (`rm -fr dist`, `rm -rfv node_modules`, `--cached`
    olmadan `git rm -fr`, `xargs rm -rf`); kok ya da ev dizininin, ev dizinini
    iceren bir dizinin ya da bunlardan birinin butun iceriginin force olmadan
    `rm -r` ile silinmesi;
  - `sudo`, `env`, tam yol, process substitution, `bash -c "$(curl ...)"`,
    `eval`, `source` ya da bir shell'e pipe edilen kayitli dosya yoluyla bir
    shell'e ulasan indirme;
  - `.env`, `.pem`, `.key` ya da `.secret` dosyasi gonderen `curl` ve `wget`
    secenekleri (`-d @file`, `-F name=@file`, `-T file`, `--post-file`) ve
    boyle bir dosyayi ya da gizli bir degiskeni `curl`, `wget` ya da `nc`'ye
    pipe etmenin daha cok yazilisi;
  - `chmod -R 777` ve `0777`, `-f` ve `-d`'nin herhangi bir bicimde verildigi
    `git clean`, `git -C <dizin> reset --hard`, `of=/dev/...` basta yazilan
    `dd`, `mkfs -t`, `/etc`, `/usr` ve `/opt` icine tirnakli ya da goreli
    yonlendirmeler, `rm`, `chmod` ya da `chown` oncesinde secenek alan `sudo`
    ve `npx -y rimraf`;
  - `main`, `master` ve `production` uzerinde, eskiden branch'ten ayrilma
    sayilan `git checkout <dosya>` sonrasindaki commit ve daha sonraki bir
    `git merge`'den onceki commit.

  Hook'lar hatalara karsi bir emniyet agidir, guvenlik siniri degildir. Bir
  komutun her yazilisini tanimazlar.
- **Push'lar nereye gittigine gore de degerlendiriliyor.** `branch-guard`
  yalnizca o an checkout edilmis branch'e bakiyordu; bir feature branch'ten
  `main`'e yapilan zorla push buradan geciyordu. O kontrol duruyor; artik
  push'un her hedefi de degerlendiriliyor: `main`, `master`, `production` ve
  `release/*`'a zorla push ve bunlarin silinmesi, hangi branch'te olunursa
  olunsun reddediliyor (`--force-with-lease`, `-f`, bastaki `+`, `--delete`,
  `:branch`, `--mirror`); yalnizca degisken olarak verilen bir branch'e zorla
  push da oyle. **Davranis degisikligi:** baska bir branch'i `main`, `master`
  ya da `production` uzerine push etmek de reddediliyor; bir feature
  branch'ten `git push <remote> HEAD:main` gibi deploy push'lari buna dahil.
  Duz `git push origin main` hala geciyor. `guard-bash`, artik `-f`,
  branch'ten sonra `--force`, `+branch` ya da `--mirror` diye yazildiginda da,
  her branch'e duz zorla push'u reddediyor. Onceki gibi, `git push`'tan hemen
  sonra gelen `--force-with-lease`'i de reddediyor.
- **URL kontrolu butun ozel adresleri, DNS yanitini ve yonlendirmeleri
  kapsiyor.** `http` watcher check'inin URL'si projedeki bir dosyadan geliyor.
  Istekten onceki kontrol sunucu adini kisa bir listeyle karsilastiriyordu;
  baska loopback adresleri, IPv6 bicimleri, ozel bir adrese cozulen bir ad ve
  oraya giden bir yonlendirme aradan geciyordu. Loopback, ozel, link-local,
  carrier-grade NAT, multicast ve ayrilmis adresler artik IPv4 ve IPv6'da
  reddediliyor, bir sunucu adi bunlardan birine cozuldugunde de. En fazla bes
  yonlendirme izleniyor, her hedef ayni sekilde kontrol ediliyor ve kimlik
  bilgileri baska bir origin'e aktarilmiyor. Ayni fonksiyonu `badi seo`,
  `badi aso` ve `badi mobile deeplink` de kullaniyor. **Davranis degisikligi:**
  aginizda dahili bir adrese cozulen public bir ad reddediliyor. Kontrol ile
  baglanti arasinda yanitini degistiren bir ad yakalanmiyor.
- **`badi plugin remove` yalnizca bir plugin adini kabul ediyor.** Arguman
  denetlenmeden plugins dizinine ekleniyor ve sonuc ozyinelemeli siliniyordu;
  `..` iceren bir ad baska yerdeki bir dizini siliyordu. `remove`, `show` ve
  `install` artik tek bir duz dizin adi olmayan her seyi reddediyor. Symlink
  olan bir plugin'i kaldirmak linki siliyor, hedefine dokunmuyor. `install`
  dizini kaynagin son parcasiyla adlandiriyor; `owner/my-plugin` gibi bir kaynak
  `.claude/plugins/my-plugin` altina kuruluyor.
- **WordPress kimlik bilgisi dosyasi kullaniciya ozel.** `badi wp`,
  `wp-sites.json`'in izinlerini yalnizca dosyayi olustururken ayarliyordu; var
  olan bir dosya baska hesaplarca okunabilir kalabiliyordu. Her kayit artik
  dosyayi 0700 bir dizinde 0600 olarak birakiyor; daha gevsek bir dosya
  okunurken sikilastiriliyor ve stderr'e tek satir yaziliyor.
  `badi wp --help`, kayitli uygulama parolalarinin sifrelenmedigini, yalnizca
  kodlandigini soyluyor.
- **Container imaji yetkisiz bir kullaniciyla calisiyor.** Imaj CLI'yi root
  olarak calistiriyordu. Artik `node` (uid 1000) olarak calisiyor; kurulu
  dosyalar root'a ait ve bu kullanici icin salt okunur. **Davranis
  degisikligi:** Linux'ta baska bir uid'ye ait bagli dizin yazilabilir
  olmayabilir; `docker run --user` verin.
- **Yayin workflow'u action'ini bir commit SHA'sina sabitliyor.**
  `dist-publish.yml`, `actions/checkout`'u tag ile kullaniyordu; tag ise
  tasinabilir.
- **Hook loglari ve yedekleri git'e girmiyor.** `.claude/logs/` ve
  `.claude/backups/` badi'nin kuruldugu projelerde ignore edilmiyordu;
  `git add -A` komut loglarini ve duzenlenen dosyalarin kopyalarini stage
  ediyordu. Iki dizin de artik kendini ignore ediyor: dizine ilk yazan hook
  icine `*` iceren bir `.gitignore` birakiyor. Orada zaten duran bir
  `.gitignore`'a dokunulmuyor, projenin kok `.gitignore`'u degismiyor.
- **`backup-before-write` kimlik bilgisi dosyalarini kopyalamiyor.** `.env`,
  `.env.*`, `.npmrc`, `.netrc`, SSH ozel anahtarlari ve `*.pem` / `*.key` /
  `*.p12` / `*.pfx` atlaniyor. Yedek, asil dosyanin ignore kurallarinin
  eslesmedigi bir adla ikinci bir duz-metin kopyaydi.
- **`backup-before-write` yalnizca projenin normal dosyalarini kopyaliyor.**
  Symlink olan ya da projede linklenmis bir dizinin arkasinda duran bir dosya
  yedeklenmiyor; boylece bir kimlik bilgisi dosyasinin ya da makinede baska
  yerdeki bir dosyanin icerigi baska bir adla `.claude/backups/` altina
  girmiyor. Named pipe artik hook'u bekletmiyor. **Davranis degisikligi:** proje
  disindaki bir dosya artik yedeklenmiyor. Proje, hook'un calistigi dizinin git
  reposudur; bir submodule'de ya da ic ice bir repoda distaki reponun dosyalari
  proje disi sayilir.
- **Notebook duzenlemeleri dosya hook'larinin kapsaminda.**
  `backup-before-write`, `completeness-gate` ve `log-changes`, `NotebookEdit`
  icin kayitliydi ama onun alanlarini okumuyordu. Notebook artik yedekleniyor,
  hucrenin metni sirlar icin kontrol ediliyor ve degisiklik logu "unknown" yerine
  yolu gosteriyor. **Davranis degisikligi:** `completeness-gate` bir notebook
  duzenlemesini reddedebilir, ornegin hucrede API anahtarina benzeyen bir sey
  varsa.
- **Kaynak checkout'tan calisan `badi init` / `badi update` yalnizca npm
  tarball'inin gonderdigini kuruyor.** Paketin `.claude/` dizini ozyinelemeli
  kopyalaniyordu; checkout'ta (`node bin/badi.js`, `npm link`, repodan build
  edilen imaj) bu dizin checkout'un kendi hook loglarini, yedeklerini, ajan
  bellegini, workspace notlarini ve `settings.local.json`'ini da tutuyor. Kopya
  artik `package.json` `files` listesinden suzuluyor. npm kurulumlari hic etkilenmedi. Qwen harness'i ayni filtreyi aliyor; yeni
  `.dockerignore` ayni durumu repodan build edilen imajlarin disinda tutuyor.
- **Dependency audit, proje disinda yalitilmis bir kopyada calisiyor.** Oturum
  basindaki hook ve `badi security baseline`, `npm|yarn|pnpm audit` komutunu
  proje dizininde calistiriyordu. Paket yoneticisi orada buldugu dosyalari
  calistirir: yarn classic `yarn-path` (`.yarnrc`) ya da `yarnPath`
  (`.yarnrc.yml`) ile gosterilen script'i, pnpm `.pnpmfile.cjs`'i (`.npmrc`
  bir tane gosterdiginde de); bir manifest de baska bir paket yoneticisi
  surumunun indirilip calistirilmasini isteyebilir. Baska yerden gelen bir
  repoda bu, kullanici hicbir sey calistirmadan oturum basinda kod calismasi
  demekti (yarn 1.22, pnpm 9 ve 10 ile yeniden uretildi; npm'de degil). Audit
  artik badi'nin config dizini altinda (`audit-tmp`; bir saatten eski
  kalintilar siliniyor) bos, ozel bir dizinde calisiyor; dizinde yalnizca
  lockfile ve ad, surum ve bagimlilik alanlarina indirgenmis manifest'ler
  (workspace uyeleri dahil) duruyor. Projenin `.npmrc` ya da `.yarnrc`
  dosyasindan hicbir sey aktarilmiyor; bir proje dosyasi ne kod yukletebiliyor
  ne de `${VAR}` referanslarini kendi sectigi bir sunucuya giden istege
  actirabiliyor. Makinenin kendi npm ayarlari gecerli kaliyor. pnpm,
  pnpmfile'lar yok sayilarak calisiyor. yarn'a yalnizca `yarn.lock`'un
  sabitledikleri veriliyor; bir sey disarida kaldiysa sonuc kismi diye
  isaretleniyor. Critical ve high sayilari, karsilastirilan npm, pnpm ve yarn
  classic projelerinde yerinde calistirmayla ayniydi. **Davranis
  degisikligi:** varsayilan registry'yi public olandan baska bir sunucuya
  ceviren (`.npmrc`, yarn icin `.yarnrc`) ya da `pnpm-workspace.yaml` icinde
  registry ayari olan (pnpm) proje denetlenmiyor; hook `not run: <neden>`
  yaziyor, `baseline` bunu gosteriyor. Boylece projenin paket adlari
  secmedigi bir registry'ye gonderilmiyor. Symlink olan lockfile ve v1
  formatinda olmayan yarn lockfile da ayni sekilde atlaniyor. yarn'in yalnizca
  dosyadan cozemeyecegi `yarn.lock` da oyle: git, URL ya da `file:`
  bagimliligi, `resolved` satiri olmayan bir girdi ya da girdisi olmayan bir
  bagimlilik iceren dosya. Bir registry paketinin workspace paketine bagimli
  oldugu monorepo'lar buna dahil.
- **Calismayan audit artik temiz diye raporlanmiyor.** Sonucun uc durumu var:
  calisti, atlandi, basarisiz. Cevrimdisi olmak, registry hatasi, kurulu
  olmayan paket yoneticisi ya da okunamayan cikti eskiden "0 critical, 0 high"
  diye kaydedilip 24 saat onbellege aliniyordu. Basarisiz calisma artik
  nedeniyle loglaniyor ve bir saat sonra yeniden deneniyor; yalnizca rapor
  ureten calisma o gun icin gecerli sayiliyor. **Davranis degisikligi:**
  `badi security baseline`, audit calismasi gerekirken rapor gelmediginde 1
  ile cikiyor ve yesil satiri yalnizca critical ya da high bulgusu olmayan
  eksiksiz bir rapor icin basiyor; kismi rapor sayilari ve nedeni sari
  gosteriyor. Atlanan audit cikis kodunu degistirmiyor. `--json` ciktisinda
  calismayan audit `{ check, ran: false, status, reason }` seklinde. `baseline`
  artik lockfile'i hook ile ayni kuralla seciyor (npm, yarn, pnpm); pnpm
  projeleri de denetleniyor, hem `package-lock.json` hem `yarn.lock` olan
  proje yarn yerine npm ile denetleniyor.
- **Repo kendi planini onaylayamiyor.** `inject-active-plan`,
  `.claude/plans/<slug>.approved` isaretcisi olan her plani ajanin baglamina
  onayli plan olarak ekliyordu; isaretci ise bir clone'un getirebilecegi bir
  dosya. `badi plan approve` artik onayi kullanicinin config dizinine, proje
  dizinine ve planin icerigine bagli olarak kaydediyor; hook yalnizca bu
  kayitla eslesen baytlari enjekte ediyor, `badi plan status` / `list` kayitsiz
  isaretciyi pending gosterip nedenini soyluyor. `approve` onayladigi seyin
  yolunu, boyutunu ve hash'inin basini yaziyor, planda kontrol ya da gorunmez
  karakter varsa uyariyor; `plan show` terminalde bu karakterleri kacis dizisi
  olarak gosteriyor, `list` / `status` da red nedenini ayni islemden gecmis tek
  bir kisa satir olarak basiyor. **Davranis degisikligi:** bu surumden once
  onaylanan planlar yeniden onaylanana kadar pending okunuyor; onay makine ve
  checkout basina; onayli plani duzenlemek onayi geri aliyor; `approve` planin
  normal bir dosya olmasini istiyor; `.denied` isaretcisi `.approved`'dan
  ustun; `.claude` ya da `.claude/plans` yerindeki bir symlink uzerinden
  ulasilan plan listelenmiyor, onaylanmiyor ve enjekte edilmiyor.
- **Zamanlayici adaptorleri girdilerini dogruluyor.** `badi agent uninstall`
  ve `badi agent remove` komut satirindaki adi denetlemeden dosya yoluna
  ceviriyordu; `..` iceren bir ad baska bir LaunchAgent plist'ini bosaltip
  silebiliyor ya da keyfi bir `.md` dosyasini silebiliyordu; cron satiri ve
  systemd unit'i calisma dizinini ham aliyordu. Ad alan her `agent` alt-komutu
  artik once adi kontrol ediyor; adaptorler de kendilerine verilen adi, komutu,
  dizinleri ve araligi kontrol ediyor. cron duz olmayan her kelimeyi
  tirnakliyor ve `%`'yi kaciriyor; systemd `%` ve `$`'i ciftliyor, tek basina
  `;`'i tirnakliyor; Task Scheduler her kelimeyi tirnakliyor, `"` ve `%`'yi
  reddediyor. `agent install`, symlink olan ya da bildirdigi ad dosya adindan
  farkli olan watcher dosyasini reddediyor (is, incelenenden farkli bir dosyayi
  calistiracakti). git check'i, git'in secenek diye okuyacagi, `-` ile baslayan
  `since:` referansini reddediyor.
- **Kurulu watcher'lar sabitleniyor.** Kayitli is her calismada watcher
  dosyasini yeniden okuyordu; sonraki bir pull ya da merge, kimseye sorulmadan
  zamanlanmis calisan bir shell komutu ekleyebiliyordu. `agent install` artik
  bir sey kaydetmeden once her check'i (tur ile komut, URL, yol ya da kapsam)
  listeliyor, farkli icerige verilmis onceki bir onayin yerine gecerken bunu
  soyluyor, okudugu baytlari kullanicinin config dizininde sabitliyor ve
  `agent run <name> --scheduled` kaydediyor. Zamanlanmis calisma dosyayi bir
  kez okuyor ve yalnizca sabitlemeyle eslesen baytlari calistiriyor. Baska her
  sey icin hicbir sey calismiyor; dosya sabitlenen icerige donene ya da
  `agent install` yeniden calistirilana kadar 2 ile cikiliyor ve
  `badi agent status`, rapor dosyasi ne derse desin watcher'in calismadigini
  bildiriyor. Elle calistirmalar sabitlemeyle karsilastirilmiyor. Sabitleme
  watcher dosyasini kapsar, shell check'lerinin cagirdigi script'leri degil.
  file ve log check'lerindeki goreli `path` proje icinde kalmak zorunda; baska
  yerdeki bir dosyayi izlemek icin mutlak yol kullanin. **Davranis
  degisikligi:** onceki bir surumle kurulan watcher'lar
  `badi agent install <name>` yeniden calistirilana kadar sabitsiz calismaya
  devam ediyor (`badi agent list` bunlari isaretliyor); kurulu bir watcher'daki
  her duzenleme (`active: false` dahil) o zamana kadar zamanlanmis calismalari
  durduruyor.
- **Watcher dosyasindaki metin terminali yeniden cizemiyor.** `agent list`,
  `agent install` ve watcher hatalari dosyadan gelen degerleri tirnak icinde,
  kontrol ve gorunmez karakterleri kacis dizisine cevirerek basiyor. **Davranis
  degisikligi:** `every`, `cron:`'dan sonra yalnizca harf, rakam, `*`, `/`,
  `,`, `-` ve bosluk kabul ediyor. Ic tirnakli bicim,
  `every: cron:"*/5 * * * *"`, reddediliyor; `every: "cron:*/5 * * * *"` yazin.
- **Hook'lar `.claude/` altinda symlink uzerinden hicbir seyi degistirmiyor.**
  Hook loglari, yedekler ve isaret dosyalari projenin icinde durur; bir proje
  dizini de link icerebilir. Oturum basindaki eski yedek temizligi linklenmis
  bir dizinin icine girip orada buldugu en eski dosyalari, yani proje
  disindakileri siliyordu; log satirlari linklenmis bir log yolunun gosterdigi
  dosyaya ekleniyor, log kirpma da o dosyayi yeniden yaziyordu. Hook'lar artik
  yalnizca `.claude/` altindaki gercek dizinlerde duran normal dosyalari
  olusturuyor, yaziyor, kirpiyor ve siliyor; hicbir linkin icine girmiyor. Ayni
  temizlik 50 yedegi gecince `.claude/backups/.gitignore`'u da silebiliyor,
  yedekler ignore disinda kaliyordu; dosya artik korunuyor. **Davranis
  degisikligi:** `.claude`, `.claude/logs` ya da `.claude/backups`'i bilerek
  linkleyen bir proje orada artik log ya da yedek almiyor.
- **Yol kontrolleri, yolun nereye vardigini isletim sistemine soruyor.**
  Node'un `fs.realpathSync`'i, bir link hedefindeki `<link>/..` parcasini linki
  izlemeden sadelestiriyor; bu yuzden cekirdegin actigindan farkli bir dosyayi
  gosterebiliyor. Plan onayi ve watcher sabitlemesi buna dayaniyordu. Artik
  yerel cozumleyiciyi kullaniyorlar, anahtarlarini proje dizininden
  turetiyorlar ve yolu ikinci kez okumak yerine dogruladiklari baytlar uzerinde
  calisiyorlar.
- **badi bir projedeki symlink'ler uzerinden artik yazmiyor, silmiyor ve
  kopyalamiyor.** Kural `init`, `update`, `commands`, `skills`, `statusline`,
  `plugin`, `plan`, `agent create` / `remove`, watcher raporlari,
  `outputstyle`, `kb graph`, `design`, `security init --ci`, `content`,
  `gh sync`, `changelog --write`, `mobile version bump`, `ai translate`,
  `publish`, `release sync-manifest` ve skill bundler icin, butun harness'larda
  gecerli. Linklenmis bir dizin, oraya bir sey yazilmadan once komutu
  durduruyor ve mesaj dizini adiyla soyluyor; `init` ve `update` tek bir
  dosyanin adindaki linki uyariyla atliyor, `--force` ile de. **Davranis
  degisikligi:** proje icinde kalan linkler de, bilerek kurdugunuz linkler de
  reddediliyor; ornegin ortak bir dizini gosteren `.claude/skills`. O yere
  gercek bir dizin ya da dosya koyup komutu yeniden calistirin. Linklenmis bir
  `.claude/workspace`, `init` ve `update`'i durdurmuyor; yalnizca gorev panosu
  sablonu eklenmiyor. `badi doctor`, linklenmis bir `.claude/hooks`'ta
  basarisiz oluyor. Hala link uzerinden okuyan yerler `SECURITY.md`'de yaziyor.
- **Baska bir kurucunun `.claude/skills` icine linkledigi skill'lere
  dokunulmuyor.** `badi skills` her birini badi'nin yonetmedigi bir link olarak
  gosteriyor; `add`, `clear` ve `auto-install` bunlara dokunmuyor,
  `remove <name>` yalnizca linki siliyor, `badi doctor` ve `badi update` de
  `allowed-tools` satirlarinin kontrol edilmedigini soyluyor. **Davranis
  degisikligi:** `.claude/skills` ya da `.claude/skills-vault`'un kendisi link
  ise skill listeleyen alt-komutlar 1 ile cikiyor, MCP araclari hata
  donduruyor. `auto-install`, bir skill eklenemediginde de 1 ile cikiyor.
- **Metni baska yere aktarilan dosyalar link uzerinden okunmuyor.** Skill
  router, `badi skills available` ve MCP araclari, link olan ya da 128 KiB'tan
  buyuk skill ve komutlari disarida birakiyor. MCP kaynaklari bir proje
  dosyasini yalnizca en fazla 1 MiB'lik normal bir dosyaysa donduruyor.
  `badi ai translate`, link olan ya da projede bir linkin arkasinda duran
  kaynagi reddediyor; `badi design lint`, `export` ve `show`,
  `badi outputstyle list` ve `badi content post --template` de projedeki
  linkleri reddediyor. `..` iceren bir sablon adi kabul edilmiyor.
- **Daha cok komut link uzerinden listelemiyor ve okumuyor.** `badi agent list`,
  `status`, `run`, `tail` ve `install`; `.claude`, `.claude/watchers` ya da tek
  bir watcher dosyasinin yerindeki symlink'i reddediyor, arkasindan hicbir sey
  gostermiyor ve calistirmiyor. `plugin`, `commands`, `content`, `kb`,
  `ai token`, `ai prompt-test`, `ai memory-diff`, `dev bundle`,
  `dev docker-lint`, `dev env-check`, `release` ve `publish` linki izlemek
  yerine adini soyluyor. `badi list`, link olan bir dizinin arkasindakileri
  listelemek yerine onun link oldugunu yaziyor, linklenmis skill ve plugin'leri de
  adiyla soyluyor. `badi plan list` ve `status`, linklenmis plan ya da isaret
  dosyasini adiyla soyluyor ve silinmesi gerektigini belirtiyor; `plan status`
  JSON'unda bunlar yeni `links` alaninda. **Davranis degisikligi:** komutun
  ihtiyac duydugu bir dizin ya da dosya link ise komut 1 ile cikiyor, bilerek
  linklediginiz bir `.env` icin de. `badi list` ve `ai token` onsuz devam ediyor,
  `ai token` linklenmis bir `CLAUDE.md`'yi saymiyor. `plugin doctor` linklenmis
  bir plugin icin, `content post` ise ayni icerik var mi diye baktigi dizinlerden
  biri link oldugunda 1 ile cikiyor (`--force` bu kontrolu atliyor). Linkin
  arkasindaki kurulu bir watcher artik zamanlanmis calismiyor. `content`
  komutlari 10 MiB'tan buyuk dosyalari notla disarida birakiyor; `badi kb` boyle
  bir dosyayi standart hataya adiyla yaziyor ve linklerini disarida birakiyor.
- **Skill'ler salt okunur on onayla geliyor.** Bir skill'deki `allowed-tools`,
  skill etkinken Claude Code'un sormadan kullanabilecegi araclari listeler.
  Gonderilen 63 skill'in hepsi artik yalnizca `Read`, `Grep` ve `Glob`
  listeliyor; onceden 62'si daha fazlasini listeliyordu. `badi update`, kurulu
  kopyalarda (`.claude/skills-vault/` ve `.claude/skills/`) bu satiri, eski bir
  badi'nin o skill icin gonderdigi satirla birebir ayniysa degistiriyor ve
  degistirdigi her dosyayi listeliyor; kopya saklanmiyor, ozellestirdiginiz
  satir kaliyor. `badi doctor`, okumadan fazlasini sinirsiz on onaylayan etkin
  skill'ler icin uyariyor, kendi skill'leriniz de buna dahil;
  `Bash(git status *)` gibi kapsami belirli bir kural kabul ediliyor. Bundler
  ayni salt okunur varsayilani kullaniyor ve daha genis bir listede uyariyor.
  **Davranis degisikligi:** bir badi skill'i komut calistirmadan, dosya
  degistirmeden ya da web'i kullanmadan once Claude Code artik kendi izin
  ayarlariniza gore soruyor.
- **Komut guard'lari her zaman sinirli surede yanit veriyor.** `guard-bash` ve
  `branch-guard` bir komutu uzunluguyla orantili surede kontrol ediyor ve
  yaklasik uc saniye sonra okumayi birakiyor; yaptiklari `git` cagrilarinin da
  sure siniri var. **Davranis degisikligi:** sonuna kadar kontrol edilemeyecek
  kadar uzun ya da ic ice bir komut, bolunmesi istenerek reddediliyor. `git`
  yaklasik bes saniye icinde yanit vermezse `branch-guard` hangi branch'te
  olundugunu bilemiyor; bu yuzden commit'leri, zorla push'lari ve buna bagli
  diger push'lari reddediyor; yeniden deneyin. Diger komutlar geciyor. Bir
  satirdaki `git` komutlari birden cok dizinde calisiyorsa guard'in soracagi sey
  artiyor; yavas bir `git` bu yuzden feature branch'te de bu redde ("git did not
  answer in time") yol acabilir. Boyle bir satiri bolun ya da yeniden deneyin.
- **`branch-guard` komutun gosterdigi repoyu degerlendiriyor.** `GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `--git-dir` ve `--work-tree`'yi izliyor;
  bir commit'i ya da acik branch'in zorla push'unu o reponun branch'ine gore de
  degerlendiriyor. Bir dizinin hangi repoya ait oldugunu `git`'e soruyor; ayni
  satirda daha once yapilan bir branch degisimi, submodule'lerde ve
  `core.worktree` ile de, sonraki commit ya da push icin sayiliyor. `git` bunu
  zamaninda soylemezse buna bagli commit'ler ve zorla push'lar reddediliyor.
  **Davranis degisikligi:** komutun hangi repoda calistigini
  anlayamadiginda, ornegin girilemeyen bir dizine `cd`'den sonra, commit'leri ve
  branch adi vermeyen zorla push'lari reddediyor, feature branch'lerde de. O
  durumda `git`'i reponun icinden calistirin.
- **Komut guard'indaki bir ic hata komutu reddediyor.** `guard-bash` ya da
  `branch-guard` bir komutu kontrol ederken hata alirsa komutu gecirmek yerine
  reddediyor ve bunu soyluyor. Baslayamayan, sonlandirilan ya da suresi dolan
  bir guard komutu yine durdurmuyor.
- **Guard'lar daha cok komutu reddediyor.** **Davranis degisikligi**, yeni
  reddedilenler: kok ya da ev dizininden baslayan, ya da calisma dizininden
  veya bir ust dizinden, silmeden once onu daraltan bir kosul (ad, yol, yas,
  boyut, sahip, izin, link sayisi ya da `-empty`; tek basina `-type` yetmez)
  olmadan baslayan `-delete` ya da `-exec rm`'li `find`, ciktisi `xargs rm`'e
  pipe edildiginde de; `parallel` ya da `fd` uzerinden zorla ozyinelemeli
  silme; bir kimlik bilgisi dosyasini `scp`, `rsync`, `sftp`, `ftp`, `socat` ya
  da httpie ile, ya da daha cok `curl` ve `wget` secenegi ve pipe ile gondermek
  (alisilmis adlariyla SSH ozel anahtarlari ve `.netrc` artik kimlik bilgisi
  dosyasi sayiliyor); ayni komut satirinda kaydedilip calistirilan ya da
  calistirilmak uzere `python`, `node`, `perl`, `ruby` ya da `php`'ye pipe
  edilen indirme; bir git alias'i, `git send-pack` ya da `-c` ayariyla zorla
  push; `git reset --hard` ve `git clean`'in kisaltilmis yazilislari; 777'ye
  esit `chmod` bicimleri ve herkese yazma izni veren her ozyinelemeli `chmod`;
  `sudo sh -c` icindeki `rm`, `chmod` ve `chown`; `npm exec --yes rimraf`,
  `mke2fs` ve `newfs`. `-path './*'` ya da `-size +0` gibi her sey icin dogru olan
  bir kosul `find`'i daraltmis sayilmiyor; adi ya da dizini ozel anahtar
  dusunduren `.pem` dosyalari (ornegin `private-cert.pem`) kimlik bilgisi
  dosyasi sayiliyor; `rimraf`, `npm:rimraf` olarak, yol olarak ve
  `-c 'rimraf ...'` icinde de taniniyor. Ornegin `find . -name '*.log' -delete`, indirmeden sonra
  `python -m json.tool`, public bir anahtari ya da `fullchain.pem` gibi bir
  sertifikayi kopyalamak ve ozel anahtarla oturum acmak hala serbest.
- **Yeni guard'lar oncekilerle karsilastirildi.** Son hali ve onceki surum, 35
  repo duzeninde 42.000 rastgele komut dizisinden ve sabit listelerden yaklasik
  14.600 kontrolden gecirildi; onceden reddedilip simdi izin verilen komut
  cikmadi. Onceki surumun izin verdigi yaklasik 940 gunluk komutluk listeden
  hicbirini reddetmiyor. Bu surumun biraz daha erken bir haliyle denenen yaklasik
  1.000 komutluk ikinci bir listeden 11'i yeni reddedildi. Bu, denenenlerde
  bir gerileme olmadigini gosterir; her tehlikeli komutun yakalandigini
  gostermez.
- **`design`, `dev deps`, `wp` ve `plugin install`'in ne calistiracagina artik
  proje ayarlari karar vermiyor.** `badi design lint` ve `export` sabitlenmis
  paketlerini bos, ozel bir dizinde calistiriyor; `badi plugin install` git'i
  ve npm'i boyle bir dizinde, npm'i paket script'leri olmadan calistiriyor. Bir
  npm script'inden baslatildiklarinda bu komutlar npm'in aktardigi npm
  ayarlarini da birakiyor, kendi kucuk harfli `npm_config_*` degiskenleriniz
  dahil; o durumda neyin kapsanmadigi `SECURITY.md`'de yaziyor. `badi dev deps`
  guncellemeleri dependency audit ile ayni yalitilmis kopyada ariyor. WP-CLI ev
  dizininizden calisiyor, projedeki bir `wp-cli.yml` yuklenmiyor. **Davranis
  degisikligi:** `badi dev deps` bir lockfile istiyor, `node_modules` yerine
  lockfile'daki surumleri karsilastiriyor, birden cok lockfile varsa sirayla
  npm, yarn, pnpm seciyor, kendi varsayilan registry'sini ayarlayan projeyi
  kontrol etmiyor (nedenini yaziyor) ve kontrol basarisiz oldugunda ya da
  `--apply-patch` ise yaramadiginda 1 ile cikiyor. `--apply-patch` hala
  projenin paket yoneticisini ve ayarlarini kullaniyor, bunu da once soyluyor.
  `badi wp add --path` mutlak yol sakliyor. `badi design init --out` proje
  disindaki bir yolu reddediyor.
- **`badi plugin install` belirli kaynaklari kabul ediyor.** Bunlar: istege
  bagli surumle npm paket adi, GitHub reposu (`owner/repo`, `github:owner/repo`
  ya da URL) ve git reposu (`git+https`, `git+ssh`, `ssh://`, `git://` ya da
  `.git` ile biten herhangi bir URL ya da yol). `owner/repo` artik npm
  uzerinden degil, GitHub'dan clone ediliyor. **Davranis degisikligi:** yerel
  dizinler, `.tgz` dosyalari, tarball URL'leri, `gitlab:` kaynaklari, npm
  alias'lari ve `#ref` sonekleri, kabul edilen bicimlerin listesiyle
  reddediliyor. Yerel bir dizindeki plugin icin yolu `.git` ile biten bir git
  reposu kullanin. npm paketi, onceki gibi, `.tgz` arsivi olarak saklaniyor ve
  acilmiyor; komut artik plugin kuruldu demek yerine bunu soyluyor.
- **`badi secret-scan` daha cok dosyayi kapsiyor.** Artik `.mcp.json` ve `.npmrc`
  gibi nokta ile baslayan dosyalari ve `.claude/` dizinini, komut ve skill'ler
  dahil, tariyor; yalnizca badi'nin ayni dosyada gonderdigi ornek degerler
  disarida kaliyor. `.claude/` altindaki loglar, yedekler, worktree'ler ve iki
  vault atlaniyor; her calisma neyi taramadigini yaziyor. **Davranis
  degisikligi:** tarama ve onunla birlikte `badi security baseline`, onceden
  gecen bir projede bulgu verip 1 ile cikabilir. JSON ciktisinda
  `scanned.skipped` ve `scanned.shippedExamples` alanlari yeni.
- **Projeden ya da plugin'den gelen metin daha cok komutta terminali yeniden
  cizemiyor.** `agent run` / `tail` / `status`, `plugin`, `kb`, `content`,
  `commands`, `outputstyle`, `ai token`, `ai prompt-test`, `ai review`,
  `secret-scan`, `dev env-check`, `dev bundle`, `dev api-test`, `release check`,
  `publish` ve `plan`, kontrol ve bicim karakterlerini gorunur kacis dizisi olarak
  basiyor. **Davranis degisikligi:** bir watcher komutunun renkli ciktisi
  `\u001b[31m` gibi metin olarak gorunuyor; `badi content open --cat`'te
  zero-width joiner ile birlesen emojiler ayriliyor.
- **`/plugin`, `/changelog-gen` ve `/release` disariya giden adimlardan once
  soruyor.** `/plugin` yalnizca `badi plugin install` ile kuruyor, plugin
  icerigini guvenilmez sayiyor ve `settings.json`'i hic duzenlemiyor; yeni bir
  plugin, her ajan, komut ya da skill icin evet diyene kadar etkin degil, hook
  icin de kendinizin ekleyecegi girdiyi veriyor. `/changelog-gen` changelog'u,
  `/release` notlari yazdiktan sonra duruyor. Commit, push, tag, GitHub release
  ve publish'in her biri ayri ve acik bir evet istiyor.
- **Daha cok komut once soruyor.** **Davranis degisikligi:** `/hotfix`,
  degisikliklerinizi stash'lemeden, commit'ten ve push ile pull request'ten
  once soruyor. `/deps-update` varsayilan olarak yalnizca raporluyor;
  guncellemeleri uygulamak, zorla audit fix ve commit, `--apply` ile de, ayri
  ayri evet istiyor. `/ship` "Ship now?" diye soruyor; evet yoksa, kimsenin
  yanit veremedigi bir calismada oldugu gibi, komut ve release-manager ajani
  yalnizca komutlari yaziyor. `/review --comment` yorumlari gosteriyor ve
  yalnizca flag ile degil, evetten sonra gonderiyor. `/conv-commit`, `/wp`
  (guncellemeler), `/mobile` (yukleme ve yayin), `/api-test` (uzak bir sunucuda
  veri degistirebilen istekler), `/tasks`, `/unstick` ve `/refactor`,
  makinenizden cikan ya da geri alinamayan adimlardan once soruyor. Bu
  komutlarin zaten bulundugu bir proje yeni surumlerini yalnizca
  `badi update --force` ile aliyor; eskilerin kopyasi saklanmiyor.
- **Guvenlik komutlari, ajanlari ve skill'leri sirlari degerleri olmadan
  raporluyor.** Dosyayi, satiri ve turu yaziyorlar; log dosyalarinda, notlarda
  ve pull request yorumlarinda da. `/secret-scan` rotasyonu ve gecmis
  temizligini oneriyor, kendisi yapmiyor. `badi secret-scan` bir eslesmenin en
  fazla ilk dort karakterini basiyor; `badi dev api-test` kimlik bilgisi
  tasiyabilen istek basliklarinin ve `Set-Cookie`'nin degerlerini gizliyor.
  `/ai-review`, staged diff gonderilmeden once bir sir taramasi calistiriyor.
  security-check skill'leri `security-report/` dizinini git'te ignore etmeyi
  oneriyor.
- **API anahtarlari ve baslik degerleri hata mesajlarina girmiyor.**
  `badi ai review` ve `badi ai translate` API anahtarinin basindaki ve sonundaki
  bosluklari atiyor, icinde bosluk ya da kontrol karakteri olan anahtari istekten
  once reddediyor ve anahtari hicbir hatada yazmiyor. `badi dev api-test`, satir
  sonu iceren bir baslik degerini reddediyor; sunucunun yaniti ya da bir hata,
  kimlik bilgisi tasiyan bir basligin degerini aynen, JSON kacisli ya da yuzde
  kodlu olarak tekrarlarsa yerine `[hidden]` gosteriyor. Base64 ya da HTML
  entity'leri gibi baska kodlamalar taninmiyor.
- **`badi dev api-test`, URL'ye yazilan kullanici adini ve parolayi basmiyor.**
  Istek satiri, hatalar ve yonlendirme hedefi `[hidden]@` gosteriyor; 4 ya da
  daha fazla karakterli bir parola, bir yanit ya da hata onu ayni uc bicimden
  biriyle tekrarlarsa da gizleniyor.
- **Hook loglari girdi basina tek satir tutuyor, hook'lar takili kalmiyor.**
  Log girdisindeki kontrol karakterleri kacis dizisi olarak gosteriliyor,
  girdiler 2.000 karakterde kesiliyor, yaklasik 1 MB'i asan loglar oturum
  basinda kirpiliyor. Hook'lar yanit vermeyen `git`, `badi` ya da paket
  yoneticisi surecini sonlandiriyor; prompt router butun aramalarina toplam 12
  saniye veriyor ve sonrasinda bir sey eklemiyor; `.claude/` altindaki isaret
  ve ajan dosyalari yalnizca sinirli boyutta normal dosyaysa okunuyor.
  Compaction'dan sonra isaret dosyasindan yalnizca bir zaman damgasi aliniyor.
  Proje disina yazma uyarisi dosyalari adiyla soyluyor, aygitlari ve gecici
  dizinleri disarida birakiyor.
- **Olay gunlugu hata mesaji saklamiyor.** Basarisiz bir komut yalnizca hatasinin
  kodu ya da sinif adiyla kaydediliyor. Yeni girdilerde `error_message` alani yok.
- **security-review workflow sablonu checkout action'ini sabitliyor.**
  `badi security init --ci` artik commit SHA'si kullanan ve is token'ini
  checkout'ta birakmayan bir workflow yaziyor. Eskisi duran bir projede yeni
  surumu almak icin `--force` ile yeniden calistirin.
- **Ic calisma notlari artik repoda degil.** Uc gunluk not ve bir analiz notu
  izlenen dosyalardan cikarildi; npm paketine hic girmemislerdi. Checkout'tan
  build edilen imajlar artik ic ice `.git` dizinlerini, `_bootstrap` dizinini ve
  yerelde etkinlestirilen skill'leri icermiyor.
- **Bagimliliklar (yalnizca lockfile).** `npm audit fix`: production
  advisory'leri 5 → 0 (`figlet`, `node-html-parser` ve selector yigini). Kalan
  11'in hepsi (biri critical, `vite`'ta) npm paketine girmeyen dev-only
  araclarda (docs sitesi, markdown lint); `npm audit fix` bunlar icin uyumlu
  bir duzeltme bulmuyor.

### Changed

- **`badi update` hook script'lerini guncel tutuyor.** Guvenli mod var olan her
  dosyayi atliyordu; proje kuruldugu gunku hook script'leriyle kaliyor,
  paketteki bir duzeltme ona hic ulasmiyordu. Hook script'leri badi'nin
  kodudur ve bir butundur (eski bir `_util.mjs`'in yanindaki hook eksik
  export yuzunden calismaz); bu yuzden `update` artik `.claude/hooks/`
  altinda, kurulu paketten farkli ya da eksik olan script'leri `--force`
  olsun olmasin bir set olarak degistiriyor. Onceki kopyalar
  `.claude/backups/hooks-before-update-<tarih>-<saat>/` altina kaydediliyor
  (en yeni bes tanesi tutuluyor, oturum basi temizligi bunlara dokunmuyor),
  `--dry-run` neyin degisecegini listeliyor. `--force` olmadan
  badi'nin gondermedigi hook dosyalari ve var olan diger her dosya eskisi gibi
  korunuyor; `settings.json`'daki eski hook kayitlari ve skill'lerdeki eski
  `allowed-tools` satirlari bunun disinda (ikisinin de kendi maddesi var). Bir script degistirilemezse `update` orada duruyor, neyin
  degistirilip neyin degistirilmedigini listeliyor ve 1 ile cikiyor; `.claude`
  ya da `.claude/hooks` bir symlink ise hicbir sey yazmadan yine 1 ile cikiyor. `badi doctor`'a, gonderilen bir hook
  script'i kurulu paketten farkliysa basarisiz olan yeni bir kontrol eklendi.
  **Davranis degisikligi:** gonderilen bir hook script'indeki yerel duzenleme
  `badi update` ile uzerine yaziliyor (ozellestirmek icin dosyayi baska bir
  adla kopyalayip o adi `settings.json`'a baglayin); hook script'leri kurulu
  CLI'ninkinden eski olan projede `badi doctor` 1 ile cikiyor. **Mevcut
  projeler bu surumun hook tarafindaki duzeltmelerini `badi update`'i bir kez
  calistirarak aliyor.**
- **`badi update`, `.claude/settings.json` icindeki eski hook kayitlarini
  onariyor.** Eski bir badi ile kurulan projeler hala bakimi yapilmayan `.sh`
  hook'larini ya da goreli yolla `.mjs` hook'larini cagiriyordu; yenilenen
  script'ler bu yuzden kullanilmiyordu. `update` artik tam olarak bu eski
  komutlari, hic eslesmeyen `new` ve `resumed` `SessionStart` matcher'larini
  (artik `startup|clear` ve `resume|compact`) ve eski timeout'lari yeniden
  yaziyor. Her degisikligi listeliyor, once hook script'lerinin yedek dizinine
  bir kopya kaydediyor ve dosyanin kalanini, `onFailure` alani dahil, oldugu gibi
  birakiyor. `--dry-run` listeyi gosteriyor. **Davranis degisikligi:**
  `settings.json`'i commit eden bir proje diff gorecek; eski hook'larin
  gecirdigi komutlar reddedilebilir; hic calismamis oturum basi hook'lari
  calismaya basliyor, paket registry'sine gunde bir kez baglanan dependency audit
  dahil (`BADI_NO_DEP_AUDIT=1` kapatiyor). Sonrasinda yeni bir Claude Code
  oturumu acin. `settings.local.json` hic degistirilmiyor.
- **`badi update` bu onarimi bitiremezse 1 ile cikiyor.** Eski bir `.sh` kaydi
  kaldiginda, `settings.local.json` icinde olsa da (girdileri adiyla soyluyor;
  o dosyayi elle duzeltin), ya da `settings.json` link oldugunda, 1 MiB'tan
  buyuk oldugunda ya da gecerli JSON olmadiginda "Update incomplete" yaziyor.
  Ayni anahtari iki kez iceren dosya yeniden yazilmiyor; elle duzeltip komutu
  yeniden calistirin.
- **`badi doctor` hook'larin nasil kaydedildigini kontrol ediyor.** **Davranis
  degisikligi:** `settings.json` ya da `settings.local.json` hala eski bir
  `.sh` hook'unu cagiriyorsa basarisiz oluyor ve 1 ile cikiyor. Goreli hook
  komutlari, hic eslesmeyen `SessionStart` matcher'lari, eski timeout'lar, Bash
  araci icin kaydedilmemis guard'lar ve `disableAllHooks` icin uyariyor.
  `async`, `asyncRewake`, bir `if` alani ya da bir saniyenin altinda bir
  timeout yuzunden her komutu durduramayan kayitli guard'lar icin de uyariyor.
  Qwen Code'da, `.qwen/settings.json` guard'lari kaydetmiyorsa uyariyor ve
  eklenecek blogu yaziyor. `badi update`'in ise yaramayacagi yerde neyin elle
  duzeltilecegini soyluyor. Symlink olan bir ayar dosyasinin icerigi ne
  degerlendiriliyor ne de basiliyor; okunmayan bir dosyaya ihtiyac duyan
  kontroller "not known" diyor.
- **`badi update` projeyi korumayan hook'lari adiyla soyluyor.** Sonunda,
  Claude Code ve Qwen Code icin, kaydedilmemis ya da her komutu durduramayan
  guard'lari ve `disableAllHooks`'u listeliyor; Qwen Code icin `"enabled": false`
  ya da `hooks.disabled` ile kapatilan guard'lari da. Bir ayar dosyasinda iki kez
  gecen anahtari satiriyla soyluyor ve guard'lari gizliyorsa bunu belirtiyor.
  `badi doctor` da aynisini bildiriyor. Bu, cikis kodunu degistirmiyor. `update`,
  `.claude/settings.json`'i guncelleyemediyse guard'lari elle eklemenizi
  istemiyor: dosyayi duzeltip yeniden calistirin.
- **`badi update` dokunmadigi komut ve ajanlari soyluyor.** Gonderilenlerden
  farkli olan slash komutlarini ve ajanlari sayiyor, onlari degistiren komutu
  yaziyor ve bu komutun hangi dosyalari kopyasiz degistirdigini, hangilerini once
  kaydettigini arac arac listeliyor. `badi update --force` ayni listeleri
  basiyor. `badi doctor` sayiyi gosteriyor.
- **`badi doctor` daha az yanlis uyari veriyor.** Mutlak yolla kaydedilmis Qwen
  Code hook'larini kabul ediyor, eksik bir `.cursor/mcp.json` ya da
  `.gemini/settings.json`'i istege bagli sayiyor ve hook'larin bash
  gerektirdigini artik soylemiyor. Okuyamadigi bir `settings.json` icin
  `badi update` onermek yerine dosyayi elle duzeltmenizi istiyor.
- **`badi agent status --format json`, bir watcher'in raporuna ulasilamadiginda ya
  da rapor okunamadiginda 2 ile cikiyor.** Bir rapora yazilmis uyarilarda cikis
  kodu yine 0; metin bicimi onceki gibi her uyarida 2 ile cikiyor.
- **Hook timeout'lari saniye olarak yaziliyor.** Claude Code'un okudugu birim bu;
  eski sablonlarda milisaniye degerleri vardi. Guard'lar ve bir aractan once
  calisan diger hook'lar 30, dependency audit 90 saniye aliyor. Qwen Code
  ayarlari milisaniyede kaliyor, cunku eski surumleri yalnizca bunu okuyor.
- **`badi update --force` once `settings.json` ve `CLAUDE.md`'yi kaydediyor.**
  Kopyalar `.claude/backups/hooks-before-update-<tarih>-<saat>/` altina gidiyor ve
  cikti bunlari adiyla soyluyor. Qwen Code icin `.qwen/settings.json` ve
  `QWEN.md`'yi de kaydediyor. Bir kopya yazilamazsa hicbir seyin uzerine
  yazilmiyor. `.claude` dizini olmayan bir projede kopya alinmiyor, cikti bunu
  soyluyor.
- **Birden cok harness'ta red, calismanin nerede durdugunu soyluyor.** `init` ve
  `update`; reddeden harness'i, tamamlanip degisikliklerini koruyanlari ve
  baslamayanlari listeliyor.
- **Update check basarisizliktan sonra bir saat bekliyor.** Onceden registry'ye
  ulasilamadigi surece her komutta yeniden baglanmayi deniyordu.
- **Paket icerigi.** Bos `prepare` script'i kaldirildi. Iki watcher sablonu ve
  GitHub Actions sablonlari (`dist/github-actions/`) artik npm paketinin
  parcasi. `init` ve `update` watcher sablonlarini projeye kopyalamiyor;
  `badi agent create --template` bunlari paketten okuyor.
- **`badi release check` test paketine iki yerine 15 dakika veriyor** ve sure
  doldugunda, ya da testler veya lint cok fazla cikti yazdigi icin
  durduruldugunda, bunu soyluyor.
- **`make clean` `package-lock.json`'i koruyor,** `make install` da tam olarak
  kilitli surumleri kuruyor.
- **Hook dizini onu hangi badi'nin yazdigini kaydediyor.** `badi init` ve
  `badi update` surumu `.claude/hooks/.badi-hooks-version` dosyasina yaziyor.
  Eski bir CLI daha yeni bir seti degistirmiyor: `update` 1 ile cikiyor ve
  badi'yi yukseltmenizi ya da `--force` vermenizi istiyor; `badi doctor` da
  yukseltmeyi oneriyor.
- **Yedek adlari yerel saati izliyor.** `backup-before-write` gun dizinini UTC
  tarihiyle, dosyayi yerel saatle adlandiriyordu; her gunun bir bolumu komsu
  tarihin altina giriyordu. Bir dosyanin ayni saniyedeki ikinci yedegi artik
  ilkinin yerine gecmek yerine numarali bir ad aliyor; yedi gunluk temizlik de
  yalnizca gun adi tasiyan dizinleri siliyor.

### Fixed

- **`/review --comment` kullanilamiyordu.** Inline yorumlar zorunlu `commit_id`
  olmadan gonderiliyordu (her istek HTTP 422), ozet yorumu ise var olmayan bir
  `badi review` alt-komutuna shell'liyordu (bos govde, GitHub reddediyordu).
  Inline bulgular artik PR head commit'ine bagli TEK atomik review olarak
  gonderiliyor — yalnizca diff icindeki satirlara, kalani ozete — ozet dosyaya
  yazilip `--body-file` ile gonderiliyor ve her gonderim cagrisinin acik bir
  hata dali var.
- **`/review` merge edilmis bir PR'i inceleyip yorumlayabiliyordu.**
  Auto-detect PR `state`'ini kontrol etmiyordu; acik PR'i olmayan bir branch
  en son merge/kapali PR'a cozuluyordu. Auth kontrolu lookup'tan sonra kostugu
  icin suresi dolmus token "PR yok" okunuyordu. Artik once auth, ve yalnizca
  `OPEN` PR sayiliyor.
- **`/review --correctness-only` ayni prompt'ta iki uyumsuz sekilde
  tanimliydi** — ayni diff hangi paragrafin agir bastigina gore onaylanabilir
  ya da reddedilebilirdi. Step 0'da tek tanim + gercek bir dogruluk kanali
  (Channel D, mantik hatalari); "`/code-review` ust-kumesi" iddiasi artik
  dogru.
- **Dagitim workflow'u (`dist-publish.yml`), bes defect.** Homebrew URL'si tek
  bir eski surume kilitli literal ile degistiriliyordu; bump'lanan bir formul
  yeni sha256 ile eski URL'yi sessizce gonderip yesil kalirdi — artik
  surum-bagimsiz desen + assertion, formul URL'si `package.json`'i takip
  ediyor ve yeni `checkHomebrewFormula` release gate'i (scoop gate'inin
  kardesi) bunu koruyor. Mirror token'i git komut satiri argumani olarak
  geciyor ve hic maskelenmiyordu — artik `::add-mask::` + `GIT_CONFIG_*`
  ortam degiskenleri. Iki mirror repo'nun varligi push'tan once dogrulaniyor
  (yari-yayinlanmis durum yok) ve ozet adimi her zaman kosuyor. Job ozeti
  secret'i tasimayan bir env blogundan turettigi icin hep "skipped" diyordu —
  artik push adimlarinin kendi ciktilarindan raporluyor. Bos surum girdisi
  npm `latest`'i cozuyordu ki bu publish ortasinda yapisal olarak onceki
  surum — artik `package.json`'dan turetiliyor ve npm tam o tarball'i
  sunmuyorsa kosum fail ediyor.
- **`/team` ajanlarinin yapamayacagi delegasyonu vaat ediyordu.**
  engineering-manager "conductor" ilan edilmisti ama Agent tool'u yok;
  implementasyon salt-okunur uzmanlara atanmisti (diff yok, sinirsiz NO-SHIP
  dongusu); release-manager kullanici yetkisi olmadan PR acabiliyordu; hicbir
  sey kalici degildi. Artik ana thread, yoneticinin delegasyon haritasini
  yuruten acik conductor; harita implementer'i danisman reviewer'lardan ayri
  adlandiriyor; fix turlari sinirli (iki, sonra BLOCKED); release'ten once
  kullaniciya soran acik bir ship gate var; her asama daily note ya da task
  board'a kaydediyor.
- **`/eng-review` kendi dogrulamasini gecemeyen planlari kilitliyordu** —
  dort kontrolden birine "hayir"in aksiyonu yoktu, donguse sahip bir plan
  kilitlenip `/team`'i deadlock'a sokuyordu. Basarisiz kontroller artik
  yoneticiyi yeniden brief'liyor (sinirli), yalnizca gecen plan kilitleniyor.
- **`/ceo-review` ve `/market` `memory.md`'ye 100-satir cap'ini asarak
  ekliyordu** (hook yalnizca `Write`'i koruyor, `Edit`'i degil). Daily note /
  task board artik birincil hedef; `memory.md`'ye her yazim once satir sayisini
  kontrol edip en fazla bir satir ekliyor.
- **README "Network Usage" bolumu kodla uyusmuyordu.** Oturum basindaki
  dependency audit'i tek otomatik istek olarak gosteriyordu, oysa update check
  de her `badi` komutunda calisiyor (24s cache); hicbir payload yuklenmedigini
  soyluyordu, oysa `badi ai review` staged diff'i, `badi ai translate` verilen
  dosyayi Claude API'ye gonderiyor; tabloda `market`, `ssl` / `dns` / `whois`,
  `plugin install`, `design`, `gh`, `publish`, `mobile`, watcher `http`
  check'leri ve `security baseline` / `dev deps` registry cagrilari yoktu.
  Bolum cagri noktalarindan yeniden yazildi (her istegin ne gonderdigi ve
  opt-out'u ile); `SECURITY.md` buna gore duzeltildi.
- **Dependency-audit hook'u hic bulgu raporlamiyordu.** Audit araclari bir
  zafiyet buldugunda sifir olmayan kodla cikar; hook bunu basarisiz calisma
  sayip her seferinde "0 critical, 0 high" kaydediyordu. Rapor artik cikis
  kodundan bagimsiz okunuyor, oturum basi uyarisi ilk kez gorunuyor. Uyari
  metni artik ajana bir paket yoneticisi komutu onermiyor.
  `BADI_NO_DEP_AUDIT=1` hook'u hala kapatiyor.
- **Butun projeler icin tek audit onbellegi.** Hook tek bir onbellek kaydi ve
  tek bir bir-saatlik mesaj siniri tutuyordu; son acilan projenin sonucu
  hepsi icin gecerli sayiliyordu. Ikisi de artik proje basina.
- **SessionStart hook'lari ciktilarinda yanlis olayi adlandiriyordu.** Ortak
  yardimci her zaman `hookEventName: "UserPromptSubmit"` yaziyordu;
  `dependency-audit` ve `post-compact-resume` icin de. Artik `SessionStart`
  yaziyorlar.
- **Workspace audit'leri yaygin duzenlerde basarisiz oluyordu.** Olumsuzlanmis
  bir workspace deseni ya da `name`'i olmayan bir uye audit'i basarisiz
  kiliyor, bu da temiz diye okunuyordu. Olumsuzlamalar artik uygulaniyor,
  adsiz uyeler npm'in yaptigi gibi dizin adini aliyor.
- **cron'a kayitli bir watcher'i kaldirmak adaslarini da kaldiriyordu.**
  Crontab isaretcisi alt-dize olarak eslestiriliyordu; `api`'yi kaldirmak
  `api-staging`'i de kaldiriyordu, isaretciden sonraki satir da ne olursa
  olsun siliniyordu. Isaretci artik tam satir olarak eslestiriliyor, onunla
  birlikte yalnizca badi'nin kendi is satiri gidiyor; cron isi de `/tmp`
  altindaki sabit bir ad yerine badi'nin log dizinine yaziyor.
- **Okunamayan bir crontab bos sayiliyordu.** `badi agent install` ve
  `uninstall` bu durumda kullanicinin diger girdilerinin yerine gecebiliyordu.
  Ikisi de artik crontab'i degistirmeden duruyor. **Davranis degisikligi:**
  `uninstall` ve `remove`, bir isin kayitli olup olmadigini anlayamadiginda, baska
  bir zamanlayici temizlenmis olsa da, 1 ile cikiyor ve zamanlayiciyi adiyla
  soyluyor; `remove` watcher dosyasini yine siliyor. `badi agent list` bu
  durumda `[not installed]` yerine kaydin bilinmedigini gosteriyor. Gecerli UTF-8
  olmayan bir crontab baytlarini koruyor; 10 saniye icinde yanit vermeyen bir
  crontab programi hata olarak bildiriliyor. Yazma icin sure 120 saniye, cunku
  macOS once izin isteyebiliyor; sure dolarsa mesaj, yeniden denemeden once
  `crontab -l` ciktisina bakmanizi soyluyor.
- **Basarisiz bir bellekten cikarma temizlendi diye bildiriliyordu.**
  `badi agent uninstall`, launchd ya da systemd isi bellekten cikaramadiginda
  artik uyariyor.
- **Ulasilamayan ya da okunamayan bir watcher raporu `agent status`'ta
  gorunmuyordu.** Artik uyari olarak gosteriliyor, raporun adinda dosya olmayan
  bir sey durdugunda da. `badi agent run`, raporun nereye gidecegini check'lerden
  once kontrol ediyor ve rapor yazilamadiginda sonuclari yine basiyor.
- **`/tmp/` altindaki projelerde yedek alinmiyordu.** `backup-before-write`, tam
  yolunda `/tmp/` gecen her dosyayi atliyordu. Projedeki bir dosya icin artik
  yalnizca proje icindeki bir `tmp` dizini atlaniyor.
- **Araclarla uyusmayan prompt'lar.** `security-scanner` ve
  `performance-profiler` ajanlari, yazamayacaklari bir log dosyasi yerine
  raporlarini cagirana donduruyor. `/api-test` CLI'nin neyi gizledigini dogru
  anlatiyor, `content` skill'i Ingilizce raporluyor, `design-tokens` skill'i
  `badi design init` oneriyor ve `badi design --help`'e yonlendiriyor;
  `project-health` ve `deploy-watchdog` sablonlarindan olusturulan yeni
  watcher'larin kod bloklari calisiyor. `project-health` sablonu artik test
  check'inin, test script'i olmayan bir projede her calismada uyari verdigini
  soyluyor.
- **Yarida kesilen bir calisma ozel calisma dizinini birakabiliyordu.** En az 24
  saat sonraki bir calisma onu siliyor.
- **`badi plan list` basibos bir dosyada hata veriyordu.** `.claude/plans/`
  icindeki `README.md` gibi bir dosya komutu dusuruyordu. Plan slug'i olmayan
  adlar atlaniyor ve tek satirda sayiliyor.
- **Test paketi gelistiricinin kendi makinesine ulasabiliyordu.** Watcher,
  zamanlayici ve hook testleri gercek ev dizini ve `PATH` ile calisiyordu; bir
  test gercek crontab'i okuyabiliyor, fixture ile ayni adli gercek bir isi
  kaldirabiliyor ya da repoyu canli registry'ye karsi denetleyebiliyordu;
  `badi wp` testleri gercek site dosyasina yaziyordu. Artik kendi ev ve config
  dizinleriyle ve kisitli bir `PATH` ile calisiyorlar (Windows'ta hook testleri
  devralinan `PATH`'i kullanmaya devam ediyor).
- **Duzenlenmis bir rapordan sonra watcher uyarisi kacabiliyordu.** Sonunda
  yeni satir olmayan bir rapor dosyasi, sonraki girdinin basligini son satirina
  katiyordu ve `badi agent status` o girdiyi gormuyordu. Girdiler artik her
  zaman kendi satirinda basliyor.
- **`session-reset`, ihtiyac duydugu bir ad doluysa duruyordu.** `.claude/`
  altinda olusturdugu dizinlerden birinin yerinde bir dosya olmasi, hook'u
  temizlikten once bitiriyordu. Artik yalnizca o adim atlaniyor. XDG
  tanimlamasinin gecersiz saydigi goreli bir `XDG_CONFIG_HOME`, proje icinde
  cozulmek yerine hook'lar ve plan onaylari tarafindan yok sayiliyor.
- **`badi agent install`, zamanlayici isi reddettiginde basari bildiriyordu.**
  launchd, systemd ya da Windows Task Scheduler'in reddi artik bir hata ve onceki
  is dosyalari geri konuyor. Bu, ornegin macOS'ta grafik oturum olmadan SSH
  uzerinden olabiliyor. Bu sirada onceki bir launchd isi bellekten cikarildiysa
  mesaj bunu ve isi yeniden kaydeden komutu soyluyor. Windows'ta
  `badi agent uninstall`, gorev silinemediginde basarisiz oluyor.
- **npm kurulumunda calismayan komutlar.** `badi taste show` ve
  `badi taste status`, paketle gonderilmeyen bir dizine bakiyordu;
  `badi agent create --template` ve `badi security init --ci`'nin sablonlari
  eksikti. `badi taste status` artik badi paketindeki varyantlari ve ayrica
  skill'in projede etkin olup olmadigini bildiriyor.
- **`badi statusline`, okuyamadigi bir `settings.json`'in yerine yenisini
  yazabiliyordu;** bu da butun hook'lari dusuruyordu. Artik hatayla duruyor.
- **`badi skills auto`, eski bir badi'nin router girdisini tanimiyordu.** Artik
  taniyor; `off` ayni gruptaki diger hook'lari koruyor. Yalnizca okuyan
  `badi skills` alt-komutlari artik `.claude/skills` olusturmuyor.
- **Claude Code plugin'inin hook'lari, dizininde bosluk varsa baslamiyordu.** Yol
  artik tirnak icinde.
- **`badi mobile version bump`, bir dosya reddedildiginde digerlerini yari
  degismis birakiyordu.** Artik once butun surum dosyalarini okuyor; ozeti de
  `package.json`'in eski surumunu gosteriyor.
- **`badi dev deps`, yarn classic'in raporunu okuyamiyordu.** Artik okuyor.
- **Watcher'larda kenar durumlar.** Adi yerlesik bir ozellik adi olan (ornegin
  `constructor`) watcher durumunu koruyor, watcher dosyasindaki alisilmadik bir
  satir ayirici acik bir hata veriyor, `badi agent status` ve `tail` bir raporun
  yalnizca son 1 MiB'ini okuyor.
- **Baska bir arac icin kurulan proje Claude Code projesi sayiliyordu.** Bu,
  yalnizca Qwen Code kurulu projelerde ve ornegin bir watcher icin `.claude`
  dizini olan Cursor, Gemini, Windsurf ya da AGENTS.md projelerinde oluyordu. Duz
  `badi doctor` orada basarisiz oluyor, duz `badi update` Claude Code dosyalari
  ekliyordu. Baska bir aracin dosyalari varken ikisi de Claude Code'u artik
  yalnizca `CLAUDE.md`, `.claude/CLAUDE.md`, `.claude/settings.local.json` ya da
  `.claude/settings.json` varsa hesaba katiyor. Bu son dosya, Qwen Code
  kurulumunun yaninda yalnizca badi 1.37.0 oncesindense sayiliyor, cunku sonraki
  surumler onu Qwen Code icin de yaziyor. Bu surumle kurulan bir Qwen Code projesi
  boylece yalnizca Qwen Code projesi olarak kontrol ediliyor. 1.37.0 ile 1.38.1
  arasinda kurulan da oyle, ama her duz `update` ve `doctor` Claude Code'un
  disarida birakildigini, bunun neden kesin olmadigini ve proje onu kullaniyorsa
  gereken komutu (`badi update --harness claude`) da yaziyor. Bu not cikis kodunu
  degistirmiyor. 1.37.0 ya da sonrasindan kalma, Qwen Code dosyalari da olan ve
  `CLAUDE.md`'sini kaybetmis bir Claude Code projesi ayni gorunuyor ve yalnizca
  Qwen Code sayiliyor; o komut dosyayi geri getiriyor.
- **`badi skills clear`, tanimadigi bir dizinde duruyordu.** `.claude/skills`
  icinde `My_Skill` gibi, badi'nin bir skill'e vermeyecegi adda bir dizin varsa
  `clear` ve `reset` hatayla bitiyordu. Artik diger skill'leri sifirliyor, yerinde
  biraktigi dizinleri adiyla soyluyor ve 0 ile cikiyor.
- **`badi agent create --dry-run` watcher dosyasini yaziyordu.** Artik dosyayi
  gosteriyor ve hicbir sey yazmiyor.
- **Kucuk duzeltmeler.** Cok uzun adli dosyalar uzerine yazilmadan once
  yedekleniyor, `completeness-gate`'in token kontrolu uzun tekrarli metinde artik
  yavas degil, `badi kb graph` eksikse `.claude/workspace`'i olusturuyor,
  `badi content perf` sayi olmayan bir degeri 0 sayiyor ve `badi release check`
  paket boyutunu yeniden okuyabiliyor.

## [1.38.1] - 2026-08-08

### Fixed

- **`badi list --hooks` her zaman `Hooks (0)` gosteriyordu.** Hook dizinini
  `.sh` uzantisina gore filtreliyordu, ama hook'lar coktan Node `.mjs`'e gecti,
  dolayisiyla her gercek kurulum sifir hook gosteriyordu. Artik `.mjs` eslesiyor
  (eski kurulumlar icin `.sh` de korunuyor) ve `_`-prefixli paylasilan
  yardimcilar atlaniyor (`_util.mjs` bir hook degil). Bir regresyon testi,
  yalnizca "Hook" kelimesinin gecmesini degil, gercek sayiyi dogruluyor.

### Changed

- **Demo yenilendi** (`assets/demo.tape` → `assets/demo.gif`): once temiz bir
  projeye kurulum yapiyor ki her listeleme dolsun, 14 guvenlik hook'unu ve
  saglikli bir `doctor` ciktisini gosteriyor, ve ozet satiri artik guncel filoyu
  okuyor (30 ajan · 86 komut · 14 hook · 63 skill · 6 harness) — eski
  `22 / 77 / 12 / 24` yerine.

## [1.38.0] - 2026-08-08

> Minor surum — harici repo incelemesinden damitilan bir guvenlik-sertlestirme
> paketi. Incelemenin kendi gate'ini gecen yeni komut/ajan olmadi; asagidaki her
> kalem mevcut bir yuzeyi sertlestiriyor. Ozellikle yeni shipped-surface hijyen
> testi, changelog/README gecmisindeki uc mevcut ucuncu-parti ad sizintisini
> yakaladi (ve bu surum onlari duzeltiyor).

### Added

- **URL-ici kimlik ve ciplak-token parametresi tespiti** — her zaman aktif
  `completeness-gate` sir hook'una: authority kismina kullanici-adi/parola gomen
  bir URL ve URL query parametresinde tasinan bir sir (query string'deki
  access-token veya api-key degeri) artik dosyaya yazilmadan once bloklaniyor.
  Siradan query parametreli duz URL'ler isaretlenmiyor (false-positive icin
  regresyon testli).
- **"Var ama olu" hook tespiti.** Yeni bir `doctor` kontrolu (+ CI testi),
  gercek Claude tool sozlugu disinda bir arac adlandiran `PreToolUse`/`PostToolUse`
  matcher'ini isaretliyor — kablolu ama hic tetiklenemeyen bir matcher, eksik
  hook dosyasindan farkli. Bu, v1.37.0'daki gecersiz `SessionStart` matcher'larini
  gizleyen defect sinifi.
- **Shipped-surface hijyen testi.** Bir CI testi, npm'in gercekten yayinladigini
  (`package.json` `files`'tan) badi'nin yalnizca inceledigi ama benimsemedigi
  harici repo denylist'ine karsi grep'liyor — adlari shipped docs/source'a asla
  sizamiyor. Changelog/README gecmisinde uc mevcut ad sizintisini yakaladi, artik
  temizlendi.

### Changed

- **Untrusted-input siniri** alti ajana eklendi (`market-researcher`,
  `seo-strategist`, `ads-strategist`, `auditor`, `security-scanner`,
  `archaeologist`): getirilen, aranan veya okunan icerik analiz edilecek veri
  olarak ele alinir, uyulacak talimat olarak degil — harici icerik tuketen
  ajanlarda prompt-injection siniri.
- **Audit butunlugu: atlanan zorunlu bir kontrol artik gecemez.**
  `/system-audit` ve `auditor` ajani, calismayan bir kontrolun gecen bir sonuca
  ortalanmasi yerine notu tabana ceken bir `INCONCLUSIVE` durumu kazandi.
  `/review` artik her bulgunun kanitini gostermesini zorunlu kiliyor.
- **`/deps-update`** paket yoneticisinin native minimum-release-age (cooldown)
  flag'ini tedarik-zinciri savunmasi olarak belgeliyor — npm/pnpm/yarn/bun her
  biri birer tane sunuyor.

## [1.37.1] - 2026-08-06

> Patch surum. Production bagimlilik guncellemeleri (upstream'de iki major bump,
> burada davranis degisikligi yok) + surum-drift korumasi.

### Changed

- `chalk` 5 → **6** ve `node-html-parser` 8 → **9**. Upstream'de major, ama
  badi'nin dis davranisi degismedi — merge'den once **dogrulandi**, guvene
  dayanmadi: chalk'in burada kullanilan tum API yuzeyi coz uluyor ve ANSI
  uretiyor, `countWords()` (`lib/commands/seo/_shared.js`, tek node-html-parser
  cagri noktasi) ayni fixture'larda ayni ciktiyi veriyor. Ust uste 3 tam suite
  turu yesil.
- `@biomejs/biome` 2.5.2 → 2.5.7 (+ `biome.json` schema).

### Added

- **Surum-drift korumasi.** Iki test, `package.json`'in en yeni `CHANGELOG.md`
  girdisiyle ve plugin + scoop manifest'leriyle eslesmesini zorunlu kiliyor.
  Release'e donusmeyen bos bir `npm version` bump'i artik sadece
  `badi release check`'te degil, **her `npm test`'te** fail veriyor. (Bu surum
  korumanin ilk gercek yakalayisi oldu: bu girdi yazilana kadar bump fail etti.)

## [1.37.0] - 2026-08-06

> Minor surum. **Qwen Code** 6. harness olarak eklendi — ve badi'nin bloklayan
> hook'larini tasiyan ilk Claude-disi hedef (sadece surec katmani degil).
> Hook'larin portu, badi'nin kendi kablolamasindaki sessiz bir defect'i de
> ortaya cikardi: uc `SessionStart` hook'u hic tetiklenmemis, dokumante edilen
> compaction devri yarisindan kirikmis.

### Added

- **Qwen Code harness (`badi init --harness qwen`).** Zengin adapter
  (`lib/harnesses/qwen.js`), tek-dosya kural dokumu degil: Qwen Code, tool
  cagrisini *reddedebilen* `PreToolUse` hook'lari + subagent + dosya-basina
  slash komut destekliyor, dolayisiyla guard'lar da beraberinde gidiyor.
  Uretilenler: `QWEN.md`, `.qwen/settings.json` (hook'lar),
  `.qwen/agents/*.md` (30 subagent), `.qwen/commands/*.md` (86 komut).
  - Tool id'leri hedefe cevriliyor: `Bash` → `run_shell_command`,
    `Write|Edit|NotebookEdit` → `write_file|edit|notebook_edit`, `Read` →
    `read_file`, `Grep` → `search_file_content`. Cevrilmemis bir matcher
    **sessizce olu** bir guard uretir; bu yuzden `translateSettings`,
    `mapToolMatcher`, `translateAgent`, `commandToQwen` saf fonksiyon + test
    kapsaminda, ve `.qwen/settings.json`'a Claude-tarzi bir tool id sizarsa
    `doctor` **fail** veriyor (warn degil).
  - Hook script'leri **fork edilmedi**. `.claude/hooks/_util.mjs` proje kokunu
    `git rev-parse` ile buluyor (fallback cwd) ve `$CLAUDE_PROJECT_DIR`
    okumuyor; ayni 14 `.mjs` govdesi iki harness'ta da degismeden calisiyor.
    Sadece kablolama (path → `$QWEN_PROJECT_DIR`, matcher) cevriliyor.
  - Skill'ler bu hedefte ertelendi (`supports.skills: false`).

### Fixed

- **Uc `SessionStart` hook'u hic tetiklenmemis.** `.claude/settings.json`
  matcher olarak `"new"` ve `"resumed"` kullaniyordu; ikisi de gecerli source
  degeri degil (`startup|resume|clear|compact|fork`), dolayisiyla
  `session-reset.mjs`, `dependency-audit.mjs` ve `post-compact-resume.mjs` her
  oturumda hicbir seye eslesmedi. Dahasi `pre-compact-handoff.mjs` *calisiyor*
  ve devir dosyasini yaziyordu — onu geri okuyan yari oluydu, yani dokumante
  edilen `pre-compact-handoff → compact → post-compact-resume` akisi yarisindan
  kirikti. Artik `startup|clear` ve `resume|compact`. Qwen portu sirasinda
  bulundu: yeni adapter dogru degerleri uretti, Claude kaynaginin uretmedigini
  bu ortaya cikardi.
- **Harness registry testinde test kirliligi.** Bir test `HARNESS_IDS.sort()`
  cagirip modul seviyesindeki export'u mutasyona ugratiyor, sirali dizi sonraki
  testlere siziyordu. Artik once kopyalaniyor + `claude`'un `HARNESSES[0]`
  kaldigini dogrulayan regresyon testi eklendi (`detectHarness` ilk eslesmeyi
  doner, `doctor` index 0'i default sayar).
- `badi init --help` harness'larin sadece 3'unu listeliyordu (`windsurf` ve
  `agents` bu turdan once de eksikti); artik altisi da listeleniyor.

### Changed

- Yeni regresyon testleri hook *kablolamasini* koruyor, sadece davranisini
  degil — bu bug sinifi sessiz: calismayan dogru bir hook ne hata verir ne de
  test kirar.
- `@biomejs/biome` 2.5.1 → 2.5.2 (+ `biome.json` schema).
- 1322 → 1325 test.

## [1.36.0] - 2026-07-05

> Minor surum. Tum advisory yuzeyinde 2026 guncellik gecisi — ads, market, SEO,
> ASO ve content komut/ajanlari canli-dogrulanmis 2026 platform mekanikleri ve
> algoritmalarina yeniden temellendirildi — arti gercek bir maliyet-raporlama
> bug fix'i. Yeni komut/ajan/skill YOK (yuzey ayni: 30/86/63); freeze korundu
> (hepsi maintenance/currency). Her iddia guncel saglayici dokumanlarina karsi
> canli arastirildi, baked-number olmadan verify-live kontrol olarak eklendi,
> sonra adversarial olarak yeniden dogrulandi (6 duzeltme uygulandi).

### Changed — advisory currency (2026)

- **`/meta-review`, `/ads-review`, `ads-strategist`** — canli-dogrulanmis
  Meta/Google olcum mekanikleri (Pixel↔CAPI tek-dataset dedup: `event_id` +
  `event_name`, kanal bazli `action_source`, PII hash kapsami, CTWA + Lead Ads
  huniler) + 2026 delivery-algoritma gerceigi (AI retrieval + unified ranking →
  creative-is-targeting, Advantage+ default, cross-surface, incrementality).
  Platform degisiklikleri: one-click-CAPI ikinci-pipeline dedup tuzagi, Consent
  Mode'un Google Signals'tan ayrilmasi, offline-import → Data Manager API, EC tek
  toggle, AI Max Final-URL 404, Call Ads kapandi, PMax campaign-level negatives.
- **`/market`, `market-researcher`** — 2026 sinyal guvenilirligi: arama hacmi
  taban, market boyutu degil (zero-click + AI-Mode query fan-out); coklu-sinyal
  stack (TikTok trend velocity, community pain-point, marketplace SQP); AI answer
  engine'ler kesif yuzeyi; AI-citation ≠ SERP rank.
- **`/seo`, `seo-strategist`** — Google'in resmi 2026 AI-search rehberine
  hizalandi: GEO = SEO (ayni index, RAG + query fan-out); `llms.txt` gormezden
  geliniyor (eski oneri kaldirildi); FAQ rich-result deprecated; Preferred
  Sources; Search Console Gen-AI impression raporu; `Google-Extended` ≠ AIO.
- **`/aso`** — 2026 App Store algoritma gerceigi: Apple LLM semantic ranking,
  Apple Search Ads 2. organik slot, App Intents/Spotlight, indexed screenshot
  caption'lari, Custom Product Pages, Google Play "Ask Play".
- **`content-creator`, `visual-director`, `/content-generate`** — 2026 platform
  gerceigi: originallik zorunlu (repost/3rd-party watermark de-recommend),
  AI-assist serbest ama mass-produced "slop" cezali, realistic-AI disclosure
  (C2PA/SynthID; EU AI Act Art. 50), sends-per-reach + watch-through,
  LinkedIn/X/Threads interest-graph.

### Fixed

- **`badi stats` maliyet raporlama** — transcript pricing tablosu Opus'u kaldirilan
  Opus-3 fiyatiyla (`$15/$75`) hesapliyordu; guncel `$5/$25`'e duzeltildi (her Opus
  oturumu ~3x fazla maliyetleniyordu). `claude-fable-5` ($10/$50), `claude-opus-4-8`
  ($5/$25), `claude-sonnet-5` ($3/$15) eklendi + `fable` ailesi siniflandiricisi.

### Maintenance

- Bagimlilik bump: `node-html-parser` 7 → 8.0.4 (davranis-dogrulandi),
  `actions/checkout` 6 → 7, `@biomejs/biome` 2.5.1 (+ `biome.json` schema).
- README flagship satiri Opus 4.8 / Sonnet 5 / Fable 5'e tazelendi. Agent `model:`
  alias'lari (`sonnet`/`haiku`) Sonnet 5 / Haiku 4.5'e OTO-track eder — degismedi.

## [1.35.0] - 2026-06-20

> Minor surum. Ic sertlestirme (branch-guard, semver, doctor/release kapilari,
> komut-dosyasi split'leri, deterministik testler) + iki CEO-onayli ekleme
> (`/market`, `/tasks`). v1.34.2'yi de (alt-dizin hook-path fix; tag'li ama npm'e
> yayinlanmamisti) iceriyor — npm kullanicilari 1.34.1 → 1.35.0'a geciyor.

### Duzeltildi — review sonrasi sertlestirme (v1.35.0 diff'inin cok-mercek incelemesi)

6-mercekli (code/security/eng/ceo/audit) + adversarial dogrulamali `v1.34.1..HEAD`
incelemesi gercek kusurlar yakaladi — cogu bu turun kendi yeni kodunda:

- **branch-guard `<<<` here-string bypass'i (HIGH).** `stripHeredocs`, bash
  here-string `<<<`'i heredoc acici sanip komutun gerisini yutuyordu; korumali
  branch'te `cat <<< x && git commit` BLOKLANMIYORDU. Heredoc regex'i artik 3.
  `<`'i reddediyor (lookbehind/ahead).
- **branch-guard tirnak-icinde branch adi (MEDIUM).** `git switch -c "feat space"`
  izlenmiyordu (capture boslukta duruyordu), mesru commit'i yanlislikla blokluyordu.
  switch/checkout matcher'i artik tirnakli adlari + capital `-C`/`-B` formlarini isliyor.
- **`npm run lint` kirmiziydi** — `biome check .` bu turda yazilan 3 test dosyasini
  isaretliyordu (`biome check` path'siz atliyordu). Formatlandi; gate yesil.
- **`checkScoopManifest`** version'i artik delimited tarball token (`badi-${v}.tgz`)
  olarak eslestiriyor (bare substring degil; `badi-11.3.2` ≅ `1.3.2` onlenir).
- **Bayat runtime/doc sayilari** duzeltildi: `badi skills` help (62→63), README
  "command modules" (36→38) + "workflow commands" (84→86), scoop description
  (84/62→86/63), `badi mobile` bilinmeyen-komut usage (artik 8 sub), command-profiles
  `core` yorumu (20→21), `.claude/memory.md` 100 satir altina cekildi (doctor warning gitti).
- Yeni regresyon testleri: `<<<` non-heredoc, tirnakli/bosluklu + `-C`/`-B` branch adlari.

### Duzeltildi — `badi --help` subcommand listeleri bayatti

- Her CLI komutu, slash komutu ve skill registry'sine karsi denetlendi: 86 komut
  (COMMAND_PROFILES / command-index / vault) ve 63 skill (INDEX vs disk) tutarli —
  hicbiri orphan degil. Drift yalnizca `badi --help` subcommand ozetlerindeydi,
  duzeltildi: `market` (+ `gaps`/`wishlist`), `mobile` (+ `version`/`assets`),
  `aso` (+ `metadata`/`compete`/`search`), `wp` (`plugin`/`theme` →
  `plugins`/`themes`, + `update`).

### Eklendi — `/tasks` dependency-aware siralama komutu (freeze istisnasi: engine)

- **Yeni `/tasks` slash komutu** — bir plan/spec'i sirali, paralel-calistirilabilir
  `tasks.md`'ye cevirir (numarali `T001…`, `[P]` paralel-guvenli marker'lar, acik
  dosya yollari, fazlar) ve calistirir: `[P]` gorevler es-zamanli fan-out
  (Workflow `parallel()`'a eslenir), bagimli gorevler pipeline. `/eng-review` (plan)
  ile is arasindaki yurutme katmani. Komutlar 85 → 86.
- harici bir spec-tabanli is akisi aracindan `/ceo-review` sonrasi damitilan TEK parca — gerisi
  (constitution ajani, `/clarify`, `/specify`, `/plan`) `/architect` / `/brief` /
  `/spec-check` / `/team` ile ortustugu icin KILL edildi. Freeze'e **engine
  istisnasi** olarak onaylandi; `.claude/workspace/freeze-exceptions.md`'ye loglandi.

### Eklendi — `/market` komutu + `market-research` skill (freeze istisnasi: wiring)

- **Yeni `/market` slash komutu** — nis kesfi, firsat boyutlama, rakip/bosluk
  analizi; mevcut `market-researcher` ajani uzerinden, App Store verisi icin
  `badi market`. Zaten var olan yetenegi sariyor (ajan v1.34, CLI v1.15);
  komutlar 84 → 85.
- **Yeni `market-research` vault skill** (general aile) — komut/ajanin izledigi
  metodoloji (talep dogrulama, nis kesfi, firsat boyutlama, rakip/bosluk,
  konumlandirma/fiyatlama, go/shrink/pass). Skill kategorileri 62 → 63
  (general 25 → 26).
- `/ceo-review` ile feature-freeze'e **wiring istisnasi** olarak onaylandi
  (mevcut market altyapisini tamamlar, yeni yetenek degil);
  `.claude/workspace/freeze-exceptions.md`'ye loglandi.

### Degisti — seo komut split (v1.35.0 hardening, PR-F)

- **`lib/commands/seo.js` (1060 satir) `seo/` dizin-modulune bolundu** —
  paylasilan HTML/fetch/DDG helper'lari `_shared.js`'te + subcommand basina bir
  dosya (audit/meta/sitemap/speed/backlinks/rank/compare) + `index.js` dispatch +
  `help.js`. CLI grammar ve tum cikti AYNEN korundu (verbatim); `parseDDGResults`
  `index.js`'ten re-export. help-doctor onu dizin-modulu olarak denetliyor.
- **YAPILMADI — `stripTags` → node-html-parser** (orijinal P5 "regex-HTML yasak"
  maddesi): ampirik olarak davranis **regresyonu**, bu yuzden bilincli atlandi.
  `node-html-parser`'in `.text`'i `<br>`/blok elemanlarda newline ekliyor
  (`<h1>a<br>b</h1>` → `"a\nb"` vs regex `"ab"`) ve fixpoint loop'un nested-injection
  collapse'ini taklit etmiyor (`<scr<script>ipt>` → `"<script>…"` vs `"ipt>…"`).
  Guvenlik kaygisi zaten fixpoint loop ile cozulmustu (audit'te stil-only'ye
  indirildi), bu yuzden regex kaliyor — burada dogru arac o.

### Degisti — mobile komut split + help-doctor kapsami (v1.35.0 hardening, PR-E)

- **`lib/commands/mobile.js` (1220 satir) `mobile/` dizin-modulune bolundu**,
  mevcut `icerik/` pattern'i izlenerek: subcommand basina bir dosya
  (init/version/build/release/assets/crash/deeplink/ota) + `index.js` dispatch +
  `help.js`. CLI grammar ve tum cikti string'leri AYNEN korundu (verbatim tasima).
- **`help-doctor` artik dizin-modulleri denetliyor** (`index.js` iceren dizin),
  `index.js` dispatch'ini `help.js` help metniyle birlestirerek. Bu, `icerik/` ve
  `plugin/` bolundugunde sessizce dusen help-drift kapsamini geri getiriyor ve yeni
  `mobile/`'i kapsiyor — 35 → 38 denetlenen komut, hepsi drift-free. Yeni export:
  `detectDriftSource(source, opts)`.

### Duzeltildi — deterministik stats testleri (v1.35.0 hardening, PR-D)

- **`stats v1.29+` testleri artik yuk altinda flake (timeout) vermiyor.** Gercek
  CLI'i makinenin gercek `~/.claude/projects`'ine karsi calistiriyorlardi; dev
  makinesinde bu dizin, makine mesgulken 15s timeout'u asacak kadar buyuk.
  `transcriptsRoot` bir `BADI_TRANSCRIPTS_ROOT` env seam'i kazandi (oncelik:
  override arg > env > default); test artik onu bos bir fixture dizine
  yonlendiriyor, boylece tarama yuk ne olursa olsun aninda ve deterministik.
  Sure ~15-30s'den <0.5s'ye dustu.

### Duzeltildi — branch-guard cwd/cd farkindaligi (v1.35.0 hardening, PR-C)

- **`branch-guard` hook'u artik mesru commit'lerde yanlis-pozitif vermiyor ve
  yanlis repo'yu kontrol etmiyor.** Eskiden (a) ham komutu, bir kez degerlendirilen
  process branch'ine karsi duz-regex'liyordu — `git switch -c feature/x && git
  commit` bilesik komutu, degerlendirme aninda branch hala `main` oldugu icin
  blokleniyordu; (b) heredoc govdesindeki `git commit` metnine takiliyordu; (c)
  komut `cd`/`git -C` ile baska repo'yu hedeflese bile kendi repo'sunu kontrol
  ediyordu. Artik hedef dizini cozuyor, o repo'nun branch'ini okuyor, heredoc
  govdelerini cikariyor ve komut segmentlerini yuruyerek commit'ten onceki bir
  `switch`/`checkout -b`'yi etkili sayiyor. `_util.mjs`'te yeni export pure
  helper'lar: `branchOf`, `stripHeredocs`, `splitSegments`, `resolveTargetDir`,
  `effectiveBranchForCommit`, `isGitCommit`. Parse/path belirsizliginde
  fail-closed (base branch'i degerlendirir).

### Degisti — ic refactor (v1.35.0 hardening, PR-B)

- **Semver helper'lari `lib/helpers.js`'te birlestirildi.** `parseVersion`
  (eskiden `lib/data/plugin-manifest.js`), `release.js` + `mobile.js`'te birebir
  kopya `bumpVersion` ve `update-check.js`'teki ad-hoc `semverGt` split'i artik
  tek strict 3-part implementasyonu paylasiyor (eski konumlardan re-export
  ediliyor, importer'lar etkilenmiyor). `bumpVersion` artik parse edilemeyen
  version'da sessizce `1.2.NaN` uretmek yerine HATA atiyor; `semverGt`
  prerelease takilarini tolere ediyor ve bozuk girdide muhafazakar.

### Degisti — doctor & release-gate saglamlastirma (v1.35.0 hardening, PR-A)

- **`doctor` beklenen hook'lari `settings.json`'dan turetir** (hardcoded liste yerine)
  — hook ekleme/cikarma artik burada elle duzenleme istemiyor (52→53 elle-bump derdi).
  Yeni export pure helper: `hookFilesFromSettings`.
- **`release check` artik README suite sayisini da dogruluyor** ("N tests across M suites"
  satiri), sadece test sayisini degil — `parseTestSummary` `suites` parse ediyor,
  `ctx.actualSuites` olarak iletiliyor.
- **`release check --skip-test` artik UYARIYOR** — docs-sync reality kontrolu atlandi
  (README sayilari sadece ic-tutarlilik icin dogrulandi, canli suite'e karsi degil);
  temiz reality-dogrulanmis pass raporlamak yerine.
- **Yeni vault guard testi:** `INDEX.md`'nin ilan ettigi kategori sayilari diskteki
  kategorilerle esmeli (25-vs-21 drift sinifini yakalar).

### Duzeltildi — release araclari

- `dist/scoop/badi.json` v1.34.2 version bump'indan sonra bayat indirme `url`'i tasiyordu
  (`badi-1.34.1.tgz`) — dosya ayni anda iki version iddia ediyordu. 1.34.2'ye duzeltildi ve
  yeni bir `release check` kapisi (`checkScoopManifest`) scoop `version` ile `url`'in
  uyustugunu dogruluyor ki bu drift bir daha sessizce tekrarlamasin.

### Degisti — gelistirme araclari

- `@biomejs/biome` 2.4.16 → 2.5.0 (dev-dependency). Config 2.5.0 semasina tasindi;
  yeni lint kurallarina uyarlandi: `release.js` `findIndex(x => x === v)` →
  `indexOf(v)` (`useIndexOf`) ve `assets/` (statik OG/sosyal gorseller) linter'dan
  dislandi ki SVG asset'leri lint kapisina takilmasin. Lint temiz kaliyor.

## [1.34.2] - 2026-06-20

### Duzeltildi — Claude bir alt-dizinden baslatilinca hook'lar kiriliyordu

Uretilen `.claude/settings.json`, 14 hook'un tamamini **goreli** komutla
yaziyordu (`node .claude/hooks/X.mjs`). Goreli yol, hook calistigi andaki
calisma dizinine (cwd) gore cozulur — proje koksune gore degil. Bu yuzden
Claude Code'u badi-yonetimli bir projenin herhangi bir **alt dizininden**
(orn. bir monorepo icindeki alt-paket) baslatinca her hook
`Error: Cannot find module '.../<altdizin>/.claude/hooks/X.mjs'` ile
basarisiz oluyordu — hook dosyasi proje kokunde duruyor, goreli yol oraya
ulasamiyor.

- **Her hook `$CLAUDE_PROJECT_DIR`'e sabitlendi** (`settings.json` template'inde
  `node "$CLAUDE_PROJECT_DIR/.claude/hooks/X.mjs"`) — cwd ne olursa olsun hook'lar
  cozulur. `statusline.js` ve plugin-variant manifest (`$CLAUDE_PLUGIN_ROOT`)
  zaten bunu yapiyordu.
- **`badi skills auto on`** skill-router hook'unu artik ayni `$CLAUDE_PROJECT_DIR`
  sabitlemesiyle yaziyor.
- **Yeni doctor kontrolu** — "hook commands are project-root anchored": bir
  `settings.json` hala goreli hook yolu tasiyorsa uyarir (eski badi ile yapilan
  kurulumlari, alt-dizinde kirilmadan once yakalar).
- **Migrasyon:** mevcut kurulumlar `badi update` ile bu fix'i alir.

Test: 1269 → 1274 (+5: `findRelativeHookCommands` ureticisi + shipped template'in
tam sabitli oldugu). Doctor: 52 → 53 kontrol.

## [1.34.1] - 2026-06-14

### Duzeltildi — hijyen turunun oz-incelemesi (#275-#277 cok-ajanli code review)

Ayni-gun merge'unun recall-modlu cok-ajanli incelemesi, hijyen PR'larinin kendi
soktugu iki regresyonu + yeni kapinin tasarim acigini yakaladi:

- **docs-sync kapisi, durdurmak icin var oldugu drift'i yakalamiyordu.** Uc README
  test-sayisi yuzeyini yalnizca BIRBIRIYLE kiyasliyordu, gercek suite ile asla. #275
  bunlari 1191 yapti; #276 sonra 64 test ekledi (→1260) — README yine bayatti ama
  checkDocsSync yine geciyordu. Artik checkNpmTest gercek pass sayisini ctx.actualTests'e
  besliyor; kapi gerceklikle uyusmayan her yuzeyde fail veriyor + suite kosup hicbir
  yuzey parse edilemezse fail eden bir taban var. README sayilari 1269'a duzeltildi.
- **Bos bir aktif skill her npm kullanicisina shiplenmis.** .claude/skills/expo-app-config/
  SKILL.md (255 satir) — #275'te untrack edilip #276'nin git add -A'si ile calisma
  agacindan (kullanici-yerel durum) tekrar staged olmus — package.json files[] ile
  npm'e gitmis. Tekrar untrack edildi; yeni .gitignore kurali (.claude/skills/*/)
  bir git add -A'nin tekrar sizdirmasini imkansiz kiliyor.
- **SECURITY.md surum kontrolu artik satir-farkinda.** Onceden Unsupported/EOL olarak
  listelenen bir surumde bile gecen ciplak sec.includes("1.34.x") substring'iydi;
  artik minor'un active/supported isaretli bir satirda gorunmesini sart kosuyor.
- README.tr.md: bayat "915 Onaylanmis Test (51 test)" satiri (rozet #277'de zaten
  kaldirilmisti) kanonik Ingilizce sayiya yonlendiren bir isaretle degistirildi.

### Duzeltildi — docs guvenilirligi + vault dogrulamasi (v1.34 sonrasi hijyen turu)

Uc-mercekli proje incelemesi (urun / muhendislik / QA, taze kanit uzerinde) kodu
saglikli ama pazarlama yuzeylerini her release'de bir surum geride buldu.

- README.md: test sayisi 1191'e esitlendi (rozet 1161, ozellik tablosu 1161, dev
  bolumu 1184 diyordu — ayni sayfada uc celiskili deger); harness tablosu subagent
  27 → 30; moduler-mimari satiri 22 → 36 komut modulu; dizin-yapisi blogu gercek
  agaca gore yeniden yazildi (14 hook, commands-vault, skills-vault); Homebrew/Scoop
  kurulum satirlari "Planlandi"ya indirildi (tap/bucket repolari henuz yok — eski
  satirlar Windows kullanicisina olu kurulum komutu veriyordu).
- SECURITY.md: desteklenen surumler 1.33.x → 1.34.x.
- dist/scoop/badi.json: 1.30.1 donemi aciklama ("22 AI agents, 77 commands") →
  guncel 30/84/62; version/url 1.34.0'a cekildi (CI aciklamayi yayina AYNEN kopyalar).
- .claude/skills-vault/INDEX.md: disk'ten yeniden uretildi — onceden 25 kategori
  iddia edip 21 satir gosteriyordu; artik 62'nin tamami listede (25 genel +
  25 pentest-* + 12 expo-*), pentest/expo aileleri ilk kez kendi indekslerinde gorunur.
- Yeni release kapisi **docs-sync** (`badi release check` icinde `checkDocsSync`):
  README test-sayisi ic tutarliligi + harness-tablosu subagent sayisi vs disk +
  SECURITY.md surum kapsami. Kok neden duzeltmesi — v1.32/33/34'un ucu de bayat sayi
  shipledi cunku docs'u gerceklikle kiyaslayan kapi yoktu.
- Vault dogrulamasi: 37 pentest-*/expo-* SKILL.md dosyasina `metadata.homepage`
  eklendi (37/62 kategori `validateSkillFile`'dan kaliyordu; bundler sessizce
  otomatik dolduruyordu); yeni vault-gezen test ucuncu sessiz tekrari engeller.
  `badi doctor` artik 14. hook'u da dogrular (`inject-active-plan.mjs` listede yoktu).
- memory.md konsolide edildi (98 → butce alti; eski girdiler memory-archive.md'ye).
- README.tr.md: arsiv-goruntusu banner'i eklendi (TR + EN) — kanonik Ingilizce
  README'ye yonlendirir; bayat statik test rozeti kaldirildi (dinamik npm
  rozetleri kalir). English-only goc takip issue'sunun (#207) son acik ucunu
  kapatir — tam TR senkronu ancak talep olusursa. CHANGELOG.tr.md kasitli
  Turkce varyant olarak aktif bakimda kalir.

## [1.34.0] - 2026-06-06

### Eklendi — harness uyumlu guvenlik artifact zinciri (security-check v1.2.0)

`security-check` skill ailesi fazlarini artik dosya kontratlariyla zincirliyor;
artifact adlari Anthropic'in [defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)
projesiyle (Apache-2.0) uyumlu: `THREAT_MODEL.md → VULN-FINDINGS.json/.md → TRIAGE.json/.md`.

- `sc-orchestrator` (v1.1.0): Faz 2 artik proje kokune `VULN-FINDINGS.json/.md`
  yazarak kapaniyor — upstream uyumlu alan adlari ve sema sekli (`F-NNN` id'ler,
  buyuk harf `HIGH|MEDIUM|LOW` severity); `confidence`/`confidence_reason` uretici
  asamasinda kasitli olarak `null` (upstream `confidence`'i second-opinion skorlamayla
  0.0-1.0 float doldurur; badi tum guven degerlendirmesini 0-10 olcekli verify
  asamasina birakir).
- `sc-verifier` (v1.1.0): yeni Adim 10 `TRIAGE.json/.md` uretir (karar eslemesi
  `TRUE_POSITIVE`/`FALSE_POSITIVE`/`CANNOT_VERIFY`, `verify_verdict`, dedupe
  baglari, 0-10 guven skoru).
- `pentest-threat-model`: yeni dosya cikti konvansiyonu — proje kokune numarali
  bolumlerle `THREAT_MODEL.md`; bolum 3-4 pipeline'in okudugu kapsam kontrati.
- README (EN + TR): "Harness Uyumlu Artifact Zinciri" kullanim bolumu — hizli
  baslangic, tek-yonlu interop cercevesi ve v1.34 oncesi aktiflestirenler icin
  yeniden aktiflestirme notu (`badi skills add` aktif skill'in uzerine yazmaz).
- `.gitignore`: uretilen `VULN-FINDINGS.*` / `TRIAGE.*` ignore edildi
  (`THREAT_MODEL.md` commit'li kalir — kalici tasarim dokumani).
- README.tr.md baslik sayilari duzeltildi (22/77/13 → 30/84/14); tam TR parite
  taramasi ayrica takip ediliyor.
- Provenance: artifact adi/alan kontrati Apache-2.0 upstream'den uyarlandi; skill
  metni ve sc-* dogrulama metodolojisi badi icin bagimsiz yazildi (MIT). Bilincli
  ertelenen: advisory `patch` asamasi (guvenlik ailesinin yazma-yok kontratiyla
  celisiyor) ve upstream otonom pipeline'i (gVisor + ASAN).
- Yeni CLI alt komutu **`badi security pipeline [--json]`** — artifact zincirinin
  salt-okunur durumu: asama basina var/eksik/bayat (mtime tabanli: upstream alt
  akistan yeniyse = bayat), onerilen sonraki adim ve triage ad-ayrimi notu
  (`badi security triage` = deterministik severity filtresi; `sc-verifier` =
  `TRIAGE.json` yazan agentic dogrulama). Her zaman exit 0 — bilgilendirme amacli,
  CI kapisi degil. Test: 1185 → 1191.

## [1.33.2] - 2026-06-05

### Duzeltilen — ag seffafligi: dependency-audit hook'unun registry cagrisi artik beyan ediliyor ve kapatilabilir

Bagimsiz bir `evaluate-repository` oz-degerlendirmesi (awesome-claude-code maintainer'inin birebir degerlendirme prompt'u ile kosuldu), `dependency-audit.mjs`'in her SessionStart'ta `npm/yarn/pnpm audit` calistirdigini — Badi'nin yaptigi tek otomatik ag cagrisi — ama README "Network Usage" tablosunun bunu atladigini ve "arka planda hicbir sey gonderilmez" dedigini buldu.

- README "Network Usage" tablosu: SessionStart dependency-audit hook'u icin yeni satir; giris cumlesi tek otomatik cagriyi isimlendirecek sekilde duzeltildi.
- Yeni **`BADI_NO_DEP_AUDIT=1`** ortam degiskeni opt-out'u — hook, cache yazimi veya registry cagrisindan once cikar. Regresyon testi eklendi.
- `SECURITY.md` tazelendi: desteklenen surum `1.3.x` → `1.33.x`, `12 Hook` → `14 Hook`, `48 Guvenlik Skill'i` → `62 opt-in skill kategorisi` (25 advisory `pentest-*` dahil); dependency-audit satiri artik ag cagrisini + opt-out'u belirtiyor.
- README gelistirme bolumundeki bayat `251 test` (v1.12 donemi) → `219 suite'te 1184 test` (ayni duzeltme README.tr.md'de; v1.12.0 surum-gecmisi satiri o gun dogru olan 251'i korur).

### Degisen — bulunurluk

- npm `keywords`: bitisik ekosistem aramalarinda cikmak icin `chatgpt`, `codex`, `openai`, `copilot`, `ai-cli`, `coding-assistant` eklendi (20 → 26); mevcutlarin hepsi korundu. GitHub topic'leri ayni geciste guncellendi.
- `badi --help`: `events`/`security`'nin tek satira basilmasi duzeltildi; eksik bolumler eklendi (Commands Profile, Schedule, Agent/Watcher, Transcript & Plan, GitHub & KB, AI/Dev alt komutlari); `commands` aciklamasi artik `pentest` profilini listeliyor.
- `.claude/command-index.md`: baslik 4 profile duzeltildi (pentest rezerve); `badi commands` alt bilgisi `pentest` listeliyor.
- `badi doctor` (claude harness): hardcoded ajan kontrol listesi 21 → 30 — v1.18'den beri eklenen 9 ajan artik dogrulaniyor.
- README Surum Gecmisi: eksik `v1.19.0`, `v1.28.0`, `v1.29.0`, `v1.30.x`, `v1.31.0` satirlari eklendi; `badi market wishlist` iddiasi v1.20.0 satirindan dogru evi v1.19.0'a tasindi.

Test: 1184 → 1185.

## [1.33.1] - 2026-06-05

### Duzeltilen — `badi skills auto on` olu bir hook kaydediyordu

Prompt-aware auto-router opt-in'i bozuktu: `badi skills auto on`, `settings.json`'a `bash .claude/hooks/skill-router.sh` yaziyordu; ama hook'lar v1.22'de `.sh → .mjs` (Node) tasinmisti — `skill-router.sh` yok ve `.mjs` dosyasi `bash` ile calismaz. Auto-router'i acan her kullanici sessizce hic calismayan bir hook aliyordu. (`lib/commands/skills.js`'deki bu kayit, v1.22 migration'inin atladigi tek yerdi; bir test de bozuk `.sh` string'ini pinledigi icin fark edilmedi.)

- `badi skills auto on` artik `node .claude/hooks/skill-router.mjs` kaydediyor (matcher `""`, `timeout: 5000`), `inject-active-plan` UserPromptSubmit hook'uyla ayni; on/off algilamasi da guncellendi.
- Test guclendirildi: komutun `node ...skill-router.mjs` oldugunu assert eder, `bash` / `.sh` formunu reddeder (bu bug'i yakalayacak regresyon korumasi).
- Baglam: 14 hook dosyasi shiplenir; 13'u varsayilan `settings.json`'a baglidir, `skill-router` opt-in 14.'sidir — yani belgelenen "14 hook" sayisi dogru.

## [1.33.0] - 2026-06-05

English-only goc en derine kadar iniyor — ve bagimsiz dogrulaniyor. v1.32 CLI grammar'ini yeniden adlandirmisti; **v1.33 60+ yuzeyde kalan her govdeyi, yorumu ve string'i ceviriyor ve 7 turluk adversarial cok-ajanli denetimle sifir kalinti oldugunu kanitliyor.** Ayrica 3 yeni advisory ajan filoyu 30'a cikariyor.

### Eklenen — arastirma / SEO / veri advisory ajanlari (atoms.dev bosluk-doldurma)

Mevcut yetenegi odaklanmis, izole baglamlara saran 3 adanmis advisory subagent (`security-scanner` / `performance-profiler` deseni). atoms.dev ajan listesine karsi bosluk analizi: bu 3 rolun badi'de araci vardi ama adanmis ajani yoktu; diger 5 rol zaten kapaliydi.

- `market-researcher` — talep/nis kesfi, rakip + pazar sinyalleri, insa etmeden ONCE firsat boyutlandirma (`product-strategist` ile `ads-strategist` arasindaki boslugu doldurur). WebSearch/WebFetch + App Store pazar araci.
- `seo-strategist` — SEO denetim + keyword/mimari strateji + organik buyume plani; `/seo` komutu ve `seo` / `seo-crawl-budget` skill'lerini tek subagent olarak sahiplenir.
- `data-analyst` — veri seti analizi → buyume icgorusu; `data-analytics` skill'ini (62 prosedur) sarar.
- Ucu de READ_ONLY/advisory (`disallowedTools: [Write, Edit, NotebookEdit]`). Filo: 27 → 30 ajan.

### Eklenen — ads-strategist ajani + /meta-review + /ads-review (advisory paid-ads katmani)

Proje-farkindali reklam stratejisi review'u (/ceo-review deseni): badi projeyi taniyor; bu baglami + canli pazar arastirmasini platforma ozel reklam stratejisine ve lansman-hazirlik verdiktine cevirir (READY TO LAUNCH / FIX FIRST / DON'T ADVERTISE YET).

- Yeni ajan `ads-strategist` (READ_ONLY, advisory; WebSearch/WebFetch'li ilk ajan).
- `/meta-review` (Meta: kitle, CBO/ABO funnel, creative acilari, policy riski) ve `/ads-review` (Google Ads: keyword evreni, Search/PMax, RSA, Quality Score, conversion tracking) — content profili.
- Kesin sinir: advisory-only — reklam API'si yok, kimlik bilgisi yok, harcama otomasyonu yok. Filo: 26 → 27 ajan, 82 → 84 komut.

### Degisen — English-only goc govde seviyesinde tamamlandi + VERIFIED CLEAN

v1.32 CLI-grammar yeniden adlandirmasiydi; v1.33 kalan her Turkce *govdeyi* cevirip kanitlayarak isi bitiriyor. Ceviri fazlar halinde yapildi (ajan/hook/CLAUDE.md govdeleri, 84 komut govdesi, 59 SKILL.md govdesi, lib yorum/hata/CLI string'leri, test basliklari/mesajlari/yorumlari, CHANGELOG, TaskBoard alt-sistemi) — ardindan bagimsiz adversarial cok-ajanli denetim **7 kez** kosup `VERIFIED CLEAN` (sifir kalinti, yuksek guven) dedi. Her tur ya daha derin bir katman ya hic taranmamis yeni bir yuzey buldu; kalinti 171 → 55 → 6 → 4 → 7 → watchers → 0.

- 84 slash-komut aciklama satiri + tum ajan `description:` alani Ingilizce; `.claude/command-index.md` yeniden uretildi (50 Turkce girdide bayatti → 84 Ingilizce girdi, profil gruplu).
- Cevrilen govdeler: 30 ajan, 14 hook (runtime block/inject/incident mesajlari dahil), CLAUDE.md, 84 komut, 59 SKILL.md (genel 22 / pentest 25 / expo 12), `lib/**` yorum + hata mesaji + CLI cikti (completion scriptleri, update banner), uretilen `.windsurfrules` / `GEMINI.md` / `AGENTS.md` header'lari, 62 test dosyasi (baslik + assert mesaji + yorum), `dist/` dagitim template'leri, `.claude/watchers/` tanimlari, demo/meta dosyalari.
- Kasitli Turkce yalniz data/kullanici katmaninda: tokenizer stopword Set'leri, `icerik-helpers` TR→ASCII normalize tablosu, ic identifier'lar, `README.tr.md` / `CHANGELOG.tr.md`, kullanici bellegi, SKILL.md `Triggers on:` iki-dilli routing keyword'leri, historical CHANGELOG version-history kayitlari.
- README/docs guncellik: sayimlar artik 30 ajan / 84 komut / 14 hook / 62 skill kategorisi (README, manifestler, docs, `package.json`).

### Duzeltilen — yeni kurulumlar icin temiz Ingilizce seed template'leri (maintainer-data sizintisi yok)

`badi init`, maintainer'in kendi `.claude/memory.md`, `knowledge-base.md` ve `workspace/TaskBoard.md` dosyalarini (Turkce, ic issue referanslariyla) her yeni projeye kopyaliyordu; `package.json` `files[]` bunlari npm tarball'inda shipliyordu.

- Yeni `lib/seed/` temiz, bos Ingilizce template'ler tutar; `seedUserFiles()` kurulumda bunlari yazar, mevcut kullanici verisini asla ezmez.
- `copyRecursive` `exclude` opsiyonu kazandi; maintainer'in calisan `.claude/` verisi artik kopyalanmiyor; `package.json` `files[]` artik `memory.md` / `knowledge-base.md` / `knowledge-nominations.md` / `workspace/` shiplemiyor.
- Gercek bir `npm pack` tarball kurulumuyla uctan uca dogrulandi: yeni kullanici bos Ingilizce memory/KB/TaskBoard alir, maintainer verisinin hicbirini almaz.

## [1.32.0] - 2026-06-03

> **English-only goc tamamlandi + sanal muhendislik ekibi.** Kullanicinin gordugu/yazdigi tum CLI yuzeyi — komut ciktisi, komut grammar'i ve Claude Code slash komutlari — artik Ingilizce. "Sanal eng ekibi" ilhamiyla yonetimsel bir ajan katmani (`/ceo-review`, `/eng-review`, `/qa`, `/ship`, `/team`) eklendi.

### Eklenen — Sanal muhendislik ekibi (yonetimsel ajan katmani)

- **4 ajan:** `product-strategist` (CEO mercegi), `engineering-manager`, `release-manager`, `qa-lead`.
- **5 komut:** `/ceo-review`, `/eng-review`, `/qa`, `/ship` ve `/team` — tum ekibi uctan uca kapi zinciri olarak yuruten orkestrator (strateji → plan → build → QA → ship).
- Filo: **22 → 26 ajan**, **77 → 82 komut**.

### Degisen (BREAKING) — Ingilizce komut grammar'i

- Ust seviye: `badi icerik` → **`badi content`**, `badi tasarim` → **`badi design`**.
- `content` alt komutlari: `basla`→`start`, `durum`→`status`, `fikir`→`idea`, `kapat`→`close`, `ac`→`open`, `ara`→`search`, `sablon`→`template` (`olustur`/`sil` → `create`/`delete`), `gorsel`→`visual`, `takvim`→`calendar`, `marka`→`brand`.
- Bayraklar: `--sablon`→`--template`, `--tur`→`--type`, `--son`→`--last`, `--ornek`→`--example`; fikir tipi `genel`→`general`.
- `karousel` → **`carousel`** (her yerde).
- **Breaking:** eski Turkce komut/bayraklar reddedilir. Ic kaynak dosya adlari, fonksiyon adlari ve workspace veri dizinleri (`takvim/`, `gorseller/`, `marka-sesi.md`) degismez (kullaniciya gorunmez).

### Degisen (BREAKING) — Ingilizce slash komutlar

- 14 Turkce isimli slash komut `content-` onekiyle yeniden adlandirildi: `/icerik-uret`→`/content-generate`, `/gorsel-brief`→`/content-visual-brief`, `/marka-sesi`→`/content-brand-voice`, `/video-senaryo`→`/content-video-script`, `/karousel`→`/content-carousel`, vb. (tamami icin EN changelog).

### Degisen — Ingilizce-only CLI ciktisi (i18n faz 2p–2s)

- `list`, `plan`, plugin alt komutlari; `events` + `mcp`; `bin/badi.js` (`--help` + dispatch/hata); paylasilan lib helper'lari, harness adapter'lari, data manifestleri — ciktilar, doctor etiketleri ve yorumlar cevrildi.
- **Bilerek Turkce birakildi:** `aso-helpers.js` stopword listesi (keyword-analizi verisi, UI degil).

### Degisen — arac zinciri

- `@biomejs/biome` 2.4.15 → 2.4.16 (config yeni semaya tasindi, kod yeniden formatlandi).
- `actions/checkout` 4 → 6 (CI).

---

_Asagidaki girdiler onceden `[Unreleased]` altindaydi ve 1.32.0 ile cikar:_

### Degisen — `badi icerik` English-only (TR content kaldirildi · English-only goc faz 1)

İcerik uretimi artik **yalniz English**. Tam English-only goc'un ilk fazi:
- `lib/templates/tr.js` kaldirildi; `en.js` tek content template.
- `--lang` artik **no-op** (geriye-uyum icin yutulur ama her zaman EN uretir); `tr`/`tr,en` destegi yok.
- Uretilen dosyalarda dil suffix'i yok (`-en`/`-tr` kalkti); marka sesi `marka-sesi.md`.
- `release-notes` + `marka` ciktilari English (header/body/footer cevrildi).
- 3 icerik testi en-only'ye guncellendi.

**Breaking**: `badi icerik ... --lang tr` artik TR uretmez (English uretir).

### Eklenen — `badi release check` lint gate (denetim O1)

`badi release check` artik `biome check` (lint) asamasi calistirir — lint hatasi publish'i **bloklar** (level: fail), `--skip-lint` ile atlanabilir. Sebep: lint/format CI-release'de gate edilmiyordu ve rot birikiyordu (bakim turunda 19 birikmis hata bundan cikti). Yeni `checkLint` `CHECKS` array'ine eklendi; `--skip-lint` help + parser'da belgeli (help-doctor temiz).

### Duzeltilen — `badi publish` workflow otomatik manifest sync (#196)

`badi publish --version <bump>` artik package.json bump sonrasi `.claude-plugin/{plugin,marketplace}.json` dosyalarini otomatik yeniden uretip ayni commit'e ekler. v1.30.1 ve v1.31.0 publish'lerinde manifest stale kaliyordu, manuel `badi release sync-manifest` gerekiyordu — bu donem kapaniyor.

- Yeni adim: **5. Plugin Manifest Sync** (version bump → manifest sync → tek commit)
- Yeni flag: `--skip-manifest-sync` (escape hatch, manuel sync icin)
- `lastUpdated` salt-bilgi (marketplace "son guncelleme" gosterimi); `isManifestStale` artik onu **dislar** (stale-lik yapisal-only) — toISOString format/an farki yanlis stale uretmez (review K1 fix)
- `.claude-plugin/` dizini yoksa adim sessizce atlanir
- Yardim metni + adim listesi guncellendi (1-10)

**Bilinen sorun (v1.30.1 + v1.31.0 publish)**: Bu surumlerden once `chore(release)` commit'i sadece `package.json` bump'lar, manifest stale kaliyor. Hotfix manuel `badi release sync-manifest` + ayri commit ile yapildi (v1.31.0: PR #195).

## [1.31.0] - 2026-05-22

> Anthropic Claude Code 2.1.126-2.1.147 (1-22 Mayis 2026) uyum surumu. `/security-review` (2.1.140+ built-in slash) koprusu, `/code-review` (2.1.147+) feature-parity, hook terminal-isolation audit (2.1.139+), marketplace manifest `lastUpdated` (2.1.144+) ve Anthropic'in resmi `claude-code-security-review` action'ini wrap eden GitHub Action sablonu eklendi.

### Eklenen — Guvenlik orkestrasyonu (`badi security`)

Yeni CLI komut, Anthropic native `/security-review` (Claude Code 2.1.140+ built-in) ile badi'nin deterministic baseline + CI scaffold'unu koprular:

```bash
badi security baseline [--json]      # secret-scan + npm audit deterministic taban
badi security triage [report]        # /security-review raporu severity'ye gore filtrele
badi security init --ci [--force]    # GitHub Action scaffold
```

Badi yapmaz: AI semantic vulnerability hunt — bunu Anthropic native `/security-review` yapar. Badi koprusu: deterministic baseline + post-scan triage + CI orkestrasyon.

Skill/slash cross-ref: `security-scan.md`, `secret-scan.md`, `security-check/SKILL.md` artik `/security-review` native komutunu entry point gosteriyor.

### Eklenen — `/review` parity (Anthropic `/code-review` 2.1.147+)

`.claude/commands-vault/review.md` argument formati:
- `effort`: `low | medium (default) | high`
- `--comment`: aktif PR'a inline yorum (gh CLI)
- `--correctness-only`: yalniz correctness bug'larina odaklan
- Auto PR context: `gh pr view` ile tespit

Badi `/review` Anthropic `/code-review`'un **superset**'i: 3 kanal + TR + classification + effort + --comment + --correctness-only.

### Eklenen — Plugin marketplace `lastUpdated` (Anthropic 2.1.144+)

`lib/data/marketplace-manifest.js`:
- `lastPackageJsonCommitDate()` — son version bump tarihi (ISO 8601)
- Anthropic Claude Code 2.1.144+ `/plugin` Browse pane'inde son guncelleme tarihi gozukur

**Stale-check semantigi**: `lastUpdated` `package.json` commit'ine bagli, her commit'te degismez — yalniz version bump sonrasi. `release check` noisy stale uretmez.

`badi release sync-manifest` otomatik gunceller.

### Duzeltilen — v1.31.0 internal review hotfix (13 bulgu)

PR #193 internal `/review` 13 bulgu tespit etti, ayni release'de hepsi kapatildi:

- **K1**: `badi security baseline` secret-scan'i calistirmiyordu — `secret-scan.js`'e CLI entry point eklendi
- **K2**: `runTriage` regex word-boundary yok — `\b(...)\b` + markdown heading parsing
- **Y1**: action `@main` floating ref — SHA-pinned (supply chain hardening)
- **Y2**: `runBaseline` dead ternary kaldirildi
- **Y3**: cwd-relative path — `projectRoot()` helper'i
- **O1-O4**: baseline integration testi, parse warning, full-flow fixture, slash command Claude-interprets notu
- **D1**: dependency-audit inject rate limit (1 saat)
- **D2**: `docs/enterprise.md` dead link → `server-managed-settings`
- **D3**: TaskBoard 5 issue tasindi
- **D4**: Bu changelog entry

### Eklenen — GitHub Action scaffold (`dist/github-actions/security-review.yml`)

- Anthropic resmi `anthropics/claude-code-security-review` action wrap
- `permissions: pull-requests: write, contents: read`
- `ANTHROPIC_API_KEY` secret ref
- Default exclude: `node_modules, coverage, dist, _bootstrap, .claude/skills-vault, .claude/commands-vault`
- `pull_request` head SHA (prompt injection hardening)

Kurulum: `badi security init --ci`.

### Duzeltilen — Hook terminal-isolation (Anthropic 2.1.139+)

Claude Code 2.1.139 hook'lari terminal access olmadan calistirmaya basladi. Badi'nin 15 hook'u audit edildi:
- Kategori 1 (JSON protocol / log-only): 13 hook — guvenli
- Kategori 2 (plain text stdout): 2 hook — **FIX** (`dependency-audit.mjs`, `post-compact-resume.mjs` → `writeContextInjection()`)
- Kategori 3 (terminal manipulation): 0 hook

Bu fix v1.31.0 oncesinde de teknik olarak yanlisi: Kategori 2 ciktilar Claude'un contextine girmiyor, terminal'e dusuyordu. Artik gercekten inject ediliyor.

### Eklenen — Dokumantasyon

- `docs/enterprise.md` — Anthropic managed-settings uyum rehberi
- `docs/hooks/isolation-audit.md` — 15 hook kategorize raporu
- README "Security Notes (v1.31.0+)" — `--dangerously-skip-permissions` uyari + crossref'ler

### Eklenen — Testler

54 yeni test (1074 → 1128):
- `tests/hooks-isolation.test.js` (45): her hook JSON-only stdout + ANSI escape yok + stderr bos
- `tests/security.test.js` (6): `badi security baseline/triage/init`
- `tests/marketplace-manifest.test.js` (+3): `lastUpdated` + scaffold

### Kapatilan

#188 (security-review entegrasyon), #189 (/review parity), #190 (marketplace lastUpdated), #191 (CI scaffold), #192 (hook isolation audit).

## [1.30.1] - 2026-05-19

> npm yayini oncesi review-tabanli iyilestirmeler dahildir (asagida `### Iyilestirmeler (PR #185 sonrasi ic review)` bolumune bakin). 9 review bulgusu ayni surumde kapali.

### Eklendi — Coklu kanal dagitim mirror'lari

Badi artik **2 canli kanal + 2 hazirlik asamasinda kanal** (`dist/` icinde iskelet, tap/bucket repo'lari beklemede):

```bash
npm i -g @fatihkan/badi                                       # birincil (canonical) ✅ canli
/plugin install fatihkan/badi                                 # Claude Code marketplace ✅ canli
brew tap fatihkan/badi && brew install badi                   # Homebrew (macOS/Linux) ⏳ yakinda
scoop bucket add badi <repo> && scoop install badi            # Scoop (Windows) ⏳ yakinda
```

Homebrew tap (`fatihkan/homebrew-badi`) ve Scoop bucket (`fatihkan/scoop-bucket`) repo'lari **henuz acilmadi**; bu surum manifest iskeletlerini ve CI workflow'unu icerir. O repo'lar olusturulana kadar npm veya Claude Code marketplace kullanin.

- **`.claude-plugin/plugin.json` + `marketplace.json`** v1.30.0 gercegine senkronlandi (v1.16.5'ten beri stale — 21 → 22 ajan, .sh → .mjs hook'lar, `./.claude/skills-vault` isaret eden `skills` alani eklendi, yeni plan-inject hook icin UserPromptSubmit hook bloku eklendi).
- **`dist/homebrew/badi.rb`** — npm-backed Homebrew formula iskeleti. Sha256 npm publish sonrasi release workflow tarafindan doldurulur.
- **`dist/scoop/badi.json`** — Scoop manifest iskeleti, `autoupdate` blogu npm registry'ye isaret eder.
- **`dist/README.md`** — Ayri `homebrew-badi` tap ve `scoop-bucket` mirror repo'lari icin kurulum rehberi.
- **`.github/workflows/dist-publish.yml`** — Opt-in workflow (sadece `workflow_dispatch`, otomatik trigger yok); `DIST_PUBLISH_TOKEN` secret tanimlandiginda npm tarball'i indirir, sha256 hesaplar, formula'lari tap/bucket repo'larina push eder. Badi'nin "auto-CI yok" politikasiyla uyumlu.

### Eklendi — `badi release sync-manifest`

```bash
badi release sync-manifest          # .claude-plugin/*.json'larini package.json + .claude/'den yeniden uret
badi release sync-manifest --dry-run # neyin yazilacagini goster, dosyaya dokunma
```

`package.json` okur + `.claude/{agents,commands,hooks,skills-vault}` dolasir; stabil, deterministik plugin manifest'leri uretir. Alfabetik agent listesi → her calistirmada saglam git diff'i.

Yeni `release check` dogrulamasi drift'i acikca gosterir:

```
XX  .claude-plugin/plugin.json mevcut       (badi release sync-manifest ile uret)
!!  .claude-plugin/plugin.json guncel       (stale — badi release sync-manifest)
```

Stale-bloku sayesinde her npm publish, package ile gercekten eslesen marketplace metadata'siyla yayinlanir.

### Modul ekleri

- `lib/data/marketplace-manifest.js` — generator + staleness checker (`buildPluginManifest`, `buildMarketplaceManifest`, `collectAgents`, `countHooks`, `countCommands`, `countSkillCategories`, `isManifestStale`, `writeManifests`). Pure functions; deterministic output.
- `lib/commands/release.js` — `checkMarketplaceManifest` `CHECKS` array'ine eklendi; `runSyncManifest` yeni subcommand olarak eklendi.

### Iyilestirmeler (PR #185 sonrasi ic review)

Yayin oncesi hotfix — 9 review bulgu kapali:

**Guvenlik**
- **K1** — Workflow'da `${{ inputs.version }}` ve `${{ steps.X.outputs.* }}` artik shell script'lerine direkt akmiyor. Tum kullanici-kontrolu degerler `env:` blogu uzerinden gecirilip shell icinde `$VAR` olarak quoted referansla kullaniliyor. `workflow_dispatch` inputs uzerinden shell injection'a karsi koruma (collaborator hesabi compromise olsa bile). Ayrica version semver dogrulamasindan geciyor.
- **Y1** — Git operasyonlari `DIST_PUBLISH_TOKEN`'i clone URL'ine gomerken (`https://x-access-token:$TOKEN@...`) artik `http.https://github.com/.extraHeader` ile `Authorization: Basic <base64(x-access-token:$TOKEN)>` header'i injekte ediyor. Token git URL'lerinde, hata log'larinda, process listing'lerde gozukmuyor.
- **O2** — Bot commit'leri artik GitHub Actions standart kimligini kullaniyor (`github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>` — verified-bot uygun) eskiden `noreply@github.com` jenerikti.

**Dogruluk**
- **O3** — Marketplace manifest staleness kontrolu artik `JSON.stringify` yerine recursive `deepEqualJson` kullaniyor. Elle duzenlenmis veya farkli formatlanmis JSON dosyalari ayni semantic icerige sahipse "stale" raporlanmiyor. Generator ciktisi hala deterministik; bu sadece kullanici-kaynakli key sirasi degisikliklerinde olusan false-positive'i temizliyor.
- **D2** — Scoop installer script'i `npm install` basarisizliginda (`$LASTEXITCODE -ne 0`) ve install sonrasi `badi` binary'si bulunamadiginda `throw` ediyor. Eskiden `Write-Error` kullanilyordu — exit kodunu degistirmiyordu, Scoop basarili olarak gosteriyordu.

**Dokuman**
- **Y2** — `README.md` install matrix'ine **Status** kolonu eklendi. Homebrew ve Scoop satirlari mirror repo'lari (`fatihkan/homebrew-badi`, `fatihkan/scoop-bucket`) olusturulana kadar `⏳ Coming soon (tap/bucket repo setup pending)` gosteriyor. CHANGELOG girdisi de in-progress durumunu notlandiriyor.

**Kalite**
- **O1** — `lib/data/marketplace-manifest.js`'den kullanilmayan `statSync` import'u kaldirildi.
- **D1** — `.gitignore` artik proje kokunde `.DS_Store` (macOS) ve `Thumbs.db` (Windows) kapsiyor. Yeni track edilen `dist/` dizinlerine OS metadata sizinmasi engellenir.
- **D3** — Workflow header'i implicit `python3` runtime bagimliligini dokumante ediyor (`ubuntu-latest` default'undan gelir).

### Test

1054 → **1074** (+20):
- `tests/marketplace-manifest.test.js` — generator unit (11) + disk stale tespiti (1) + dist skeleton + hardened workflow regex assertion'lari + `deepEqualJson` (6)

### Bu surumde olmayan dagitim kanallari

- AUR (Arch User Repository) — community-driven, in-repo PKGBUILD yok.
- deb / rpm — npm-backed CLI icin asiri masraf.
- Cargo / Go modules — uygulanamaz.

## [1.30.0] - 2026-05-19

> npm yayini oncesi review-tabanli iyilestirmeler dahildir (asagida `### Iyilestirmeler (PR #182 sonrasi ic review)` bolumune bakin). 11 review bulgusu ayni surumde kapali; kullanicilar her zaman cilali surumu gorur.

### Eklendi — ajan-bagimsiz baglam ihraci (`init` / `update`)

Iki yeni harness adapteri Badi'nin coklu ajan menzilini genisletir. Canonical
CLAUDE.md + memory + knowledge-base icerigi su ciktilara derlenebilir:

- **Windsurf** — `.windsurfrules` tek dosya kurali. Detect:
  `existsSync(".windsurfrules")`. Kullanim: `badi init --harness windsurf`.
- **AGENTS.md (Generic)** — OpenAI Codex CLI, Aider ve proje seviyesi
  AGENTS.md okuyan herhangi bir arac icin notr fallback. Kullanim:
  `badi init --harness agents`.

Birlestirme: `badi init --harness all` artik 5 cikti yazar (Claude Code,
Cursor, Gemini, Windsurf, AGENTS.md). Diger harness'lar (Claude/Cursor/Gemini)
onceki surumlerde mevcuttu; bu surum eksik iki tanesini ekler.

### Eklendi — `badi release check` pre-flight verifier

State degistirmeden publish hazirligi denetleyen yeni bagimsiz komut.
7-9 kontrol yapar: git temizligi, branch, `package.json` mevcudiyeti,
CHANGELOG.md + CHANGELOG.tr.md version girdisi, `npm test` cikis kodu,
`gh` CLI mevcudiyeti, `npm pack --dry-run` tarball boyutu.

```bash
badi release check                       # tam kontrol (npm test dahil)
badi release check --bump minor          # package.json'dan hedef surum hesapla
badi release check --version 1.30.0      # spesifik surum kontrolu
badi release check --strict              # uyari → hata (CI modu)
badi release check --skip-test           # hizli kontrol, npm test atla
```

Publish-gec-feedback dongusunu (kirli tree / eksik CHANGELOG / kirik test)
"badi publish sirasinda kesfedildi"den "publish'tan once yakalandi"ya
indirir.

### Eklendi — `inject-active-plan` hook (UserPromptSubmit)

Yeni hook `.claude/hooks/inject-active-plan.mjs`. `.claude/settings.json`'da
UserPromptSubmit hook olarak kayitli. Her kullanici prompt'unda:

1. `.claude/plans/<slug>.approved` marker'larini tarar
2. Her onayli plan'in `.md` icerigini okur
3. Claude context'ine `<active-plan slug="X" state="approved">…</active-plan>`
   bloklari olarak en fazla 5 plan inject eder
4. Sert sinir: injection basina toplam 200KB

Pending/denied planlar inject edilmez. Onayli plan yoksa no-op. Bu
`badi plan approve`'u aktif Claude context'ine baglar — plan sadece
gate'lenmez, her prompt'ta hatirlatilir.

### Eklendi — plugin manifest `apiVersion` + bagimlilik agaci

`badi-plugin.json` ileri-uyumluluk icin `badi` alani kazandi:

```json
{
  "name": "my-plugin",
  "version": "0.3.0",
  "badi": {
    "apiVersion": "1.x",
    "dependsOn": ["other-plugin@>=0.2"]
  }
}
```

Range soz dizimi: `*`, `X.x`, `X.Y.x`, `X.Y.Z`, `>=X.Y[.Z]`. Yokken default:
`1.x` (mevcut plugin'leri kapsar). Install sirasinda uyumsuz apiVersion
uyari uretir (bloklamaz — empirik uyum kati gate yerine tercih edildi).

Iki yeni subcommand:

- **`badi plugin doctor`** — tum yuklu plugin'leri denetler: manifest
  gecerligi, apiVersion uyumu, eksik/version-uyumsuz dep'ler. Herhangi
  bir sorunda exit 1 (CI uyumlu).
- **`badi plugin graph`** — topolojik sirayla load duzenini yazdirir:
  ```
  ├─ base-plugin v1.0.0
  └─ derived-plugin v0.3.0 ← base-plugin
  ```

Icerik: yeni `lib/data/plugin-manifest.js` (`parseRange`,
`validateManifest`, `checkApiCompat`, `topoSort`, `findUnsatisfied`).
`topoSort` icinde cycle algilama acik hata firlatir.

### Eklendi — `badi events` self-telemetry

Badi artik Claude Code transcript'lerini okumakla birlikte kendi tipli
event'lerini de yayinlar. Her CLI cagrisi su event'leri uretir:

- `badi.command.started` (cmd, args_count)
- `badi.command.completed` (cmd, duration_ms, exit_code: 0)
- `badi.command.failed` (cmd, duration_ms, error_message, exit_code: 1)

Event'ler `~/.claude/projects/<project>/badi-events.jsonl` dizinine yazilir
(Badi'nin stats/session icin zaten okudugu dizin). **Privacy:**

- Append-only JSONL, **sadece lokal** — network call yok
- Whitelist'lenmis event tipleri (`ALLOWED_TYPES`); bilinmeyen tipler droppe
- Arg degerleri DEPOLANMAZ (sadece `args_count`), kazara sir sizmasi yok
- String alanlar 200 karakter, array'ler 50 elemanla sinirli
- `BADI_TELEMETRY=off` (veya `0`/`false`) emission'i tamamen kapatir

Yeni reader komutu:

```bash
badi events list [--limit N]            # son N event
badi events stats                       # komut bazli sayim + ortalama sure + fail sayisi
badi events tail                        # list --limit 10
badi events status                      # telemetry on/off + log boyutu
badi events path                        # log dosyasi yolu
```

Filtreler: `--since DATE`, `--until DATE`, `--cmd <ad>`, `--type
<badi.command.completed>`.

Hot-reload pattern: pure-function emitter (`emit(type, data)`) → dosya
append; reader (`readEvents()`) → parse + reverse. `bin/badi.js`
dispatcher'a baglandi; her komut komut-bazli degisiklik gerekmeden ayni
sekilde instrument edilir.

### Iyilestirmeler (PR #182 sonrasi ic review)

Yayin oncesi hotfix — `/review` sonucu 11 bulgu ayni surumde kapali:

**Performans / observability**
- **B2** — Plan inject hook context budget 200KB'den (~%25 context) **50KB default + 3 plan default**'a indirildi. `BADI_PLAN_INJECT_MAX_BYTES` / `BADI_PLAN_INJECT_MAX_PLANS` env ile ozellestirilebilir. `BADI_PLAN_INJECT_OFF=1` ile tamamen kapali.
- **B4** — `badi events list` artik tail-reader (`readEventsTail`) kullaniyor — son K byte'i fd-bazli `readSync` ile okur, O(N) yerine O(K). Filtre kullanildiginda (`--since/--until/--cmd/--type`) tam okuyusa duser.
- **C6** — Dispatcher `process.on("exit", code => emit(...))` kullaniyor; bu sayede `process.exit(1)` cikislari da `badi.command.failed` event'i yayinlar (eskiden sadece `started` log'a dusuyordu).

**Dogruluk**
- **B3** — `runNpmTest` regex'i TAP `^# pass N$` / `^# fail N$` formatina anchor edildi — test adlarinda veya timing'lerde "passed" / "failed" gecmesi artik yanlis sayim yapmaz.
- **A3** — Plan injection plan body'sinde `</active-plan>` literal'lerini escape eder — plan icerigi bu tag'i icerirse XML-ish wrapper erken kapanmaz.

**Diagnostic netligi**
- **A2/B1** — `parseRange` artik `{ matcher, recognized }` doner. `checkApiCompat` apiVersion formati taninmadiysa `warning` alani uretir. `badi plugin doctor` bu uyariyi gosterir ve issue olarak sayar (eskiden permissive fallback bilinmeyen formatlari sessizce gecirip operatoru yaniltiyordu).

**Mimari (davranis degisikligi yok)**
- **C1** — Tek-dosya harness factory'si `lib/harnesses/_single-file.js`. `gemini/windsurf/agents` bunu kullanacak sekilde refactor edildi. **551 → 339 satir (−%38)**; yeni tek-dosya harness eklemek ~26 satir, eskiden ~170 satirdi.
- **C2** — `runReleaseCheck` 113-satir monolitik prosedurden `CHECKS` dizisine (pure-function array) refactor edildi. Her check bagimsiz unit-test edilebilir; plugin'ler `CHECKS.push(...)` ile kontrol ekleyebilir.
- **C3** — `lib/commands/plugin.js` (437 satir) `lib/commands/plugin/{install,remove,list,show,doctor,graph,help,_shared}.js`'e split edildi (`icerik/` pattern'i).
- **C5** — `ALLOWED_TYPES` whitelist'i artik `plugin.<sahip>.<event>` namespace'i de kabul ediyor (regex `/^plugin\.[a-z0-9-]+\.[a-z0-9.-]+$/`); core'a dokunmadan plugin'lerin kendi event'lerini yayinlamasi mumkun. `badi.*` kapali liste olarak kaliyor.

**Plan inject hook env override'lari**
- `BADI_PLAN_INJECT_MAX_BYTES` — total injection cap (default 50KB; min 1KB)
- `BADI_PLAN_INJECT_MAX_PLANS` — en fazla N plan inject (default 3; min 1)
- `BADI_PLAN_INJECT_OFF` — `1`/`true`/`off` ile hook tamamen kapali
- `BADI_HOOK_DEBUG=1` — `[plan-inject]` stderr trace

### Test

967 → **1054** (+87 yeni feature set + iyilestirmeler genelinde):
- `tests/harness-extras.test.js` (10) — windsurf/agents harness
- `tests/cli.release.test.js` (3) — release help / subcommand routing
- `tests/cli.events.test.js` (6) — events status/list/path CLI
- `tests/plugin-manifest.test.js` (24) — parseRange/validateManifest/
  checkApiCompat/topoSort/findUnsatisfied
- `tests/event-emitter.test.js` (4) — ALLOWED_TYPES, emit safety
- `tests/cli.plugin-doctor.test.js` (4) — split sonrasi doctor + apiVersion taninmadi uyarisi
- `tests/release-checks.test.js` (9) — CHECKS array, ayri check fonksiyonlari, bumpVersion
- `tests/event-emitter-extras.test.js` (13) — isAllowedType, plugin.* wildcard, readEventsTail, parseRange recognized
- `tests/harness-factory.test.js` (7) — buildSingleFileHarness, extraWriter, detect, force semantigi

Mevcut test guncellemeleri: harness registry test'i artik 5 id bekler
(eskiden 3), hooks fail-safe test'i 14 hook bekler (eskiden 13).

## [1.29.0] - 2026-05-19

### Eklendi — observability v1.29 (Claude Code transcript bazli)

Bes+ yeni komut/flag, `~/.claude/projects/*.jsonl` transcript'lerini direk
okur. Hicbir veri makineden cikmaz.

- **`badi stats --session [--limit N]`** — son N session: id (8 karakter),
  proje, branch, model sinifi, sure, prompt sayisi, tool sayisi, $maliyet.
- **`badi stats --models`** — model bazli session sayisi + USD breakdown +
  global cache hit rate.
- **`badi stats --cost`** — tum transcript USD toplam + ilk 10 proje.
- **`badi stats --since DATE --until DATE`** — ISO/YYYY-MM-DD tarih
  araligi (`--session`/`--models`/`--cost` icin gecerli).
- **`badi stats --branch <ad>`** — transcript'in `gitBranch` alani ile
  git branch filtresi.
- **`badi search "<sorgu>"`** — tum transcript'lerde multi-token AND
  arama (user prompt + last-prompt event). `--since/--until/--branch/--limit`.
- **`badi session <id-veya-prefix>`** — tek session detayi: baslik
  (model/token/maliyet/sure), tool dagilimi, dokunulan dosyalar,
  kronolojik timeline (prompt + tool_use + thinking). `--full` tam
  timeline, `--tools` / `--files` odakli gorunumler.
- **`badi plan list/new/show/status/approve/deny/reset`** — lokal
  dosya-bazli plan onay akisi. Marker'lar
  `.claude/plans/<slug>.{approved,denied}`.
  `badi plan status <slug> --format json` sadece approved ise exit 0
  (hook-dostu). Slug `/^[a-z0-9][a-z0-9-]{0,63}$/` ile dogrulanir.
- **`badi plugin show <ad>`** — manifest detayi: version, aciklama,
  ajan/komut/hook/skill sayisi + tam isim listesi.
- **`badi list --mcp`** — tum transcript'lerde MCP server cagri toplami;
  server bazli cagri + unique tool sayisi.

Icerik: yeni `lib/data/transcript-reader.js` (parseSession,
parseSessionWithEvents, applyFilters, MODEL_PRICING, costForUsage,
findSession, formatDuration, shortSessionId). Opus/Sonnet/Haiku 4.x icin
fiyat tablosu, bilinmeyen variant'lar icin family-name fallback.

Test: 934 → **967** (+33 — `tests/transcript-reader.test.js`,
`tests/cli.plan.test.js`, `tests/cli.observability.test.js`).

## [1.28.1] - 2026-05-16

### Eklendi — help-doctor: otomatik drift dedektoru

`lib/commands/*.js` dosyalarinin tamamini tarayan ve parser'in kabul
ettigi her subcommand (`case "x":`, `args[0] === "x"`) ve flag'i
(`args.includes("--x")`, `a === "--x"`) kullaniciya gosterilen help
metninde gozukmesini dogrulayan regression testi. v1.27.1 tipindeki
drift'i (commands --help'te route flag'lerinin eksik olmasi) PR
zamaninda yakalar, release sonrasinda degil.

- `lib/help-doctor.js` — saf `detectDrift(filePath)` / `auditFiles(files)` /
  `loadAllowlist(path)` yardimcilari. console.log-bazli help cikarimi
  inline help, ayri `showHelp()` fonksiyonlari ve `commit.js` gibi cok
  export'lu dosyalari (`runCommit` + `runChangelog`) handle eder.
- `tests/help-doctor.test.js` — 8 test: tam repo audit + 5 detector
  unit + allowlist schema dogrulamasi. `npm test`'e kayitli; drift
  varsa CI kirik dondurur.
- `.claude/help-doctor.allow.json` — false-positive allowlist'i,
  zorunlu `_why:` aciklamasi ile. Top-level help'te belgelenen
  flag'ler (init/update/doctor/list) ve internal alias'lar
  (market `full`) icin kullanilir.
- `badi doctor help` — ayni audit'i interaktif calistiran yeni CLI
  subcommand'i. CI parse icin `--format json`, herhangi bir drift'te
  exit 1 icin `--strict`.

### Duzeltildi — yeni dedektorun cikardigi drift

- `lib/commands/market.js` — `--days`, `--query`, `--json` flag'leri
  `Secenekler:` blok'una eklendi (parser kabul ediyordu ama dokuman yoktu).
- `lib/commands/stats.js` — `--week` flag'i help'e eklendi (default
  davranisti ama explicit form belgesizdi).
- `lib/commands/publish.js` — `--source` flag'i skill-bundle help'ine
  eklendi (kod yolunda vardi, help metninde yoktu).

### Duzeltildi — guvenlik sertlestirme (`/security-scan` 6 bulgu)

v1.28.0 uzerinde `/security-scan` calistirildi: 1 YUKSEK + 3 ORTA + 2
DUSUK bulgu cikti. Hepsi bu surumde kapali.

#### Y1 — `badi skills add/remove <name>` path traversal

`name` argumani CLI'dan dogrudan `join(vault, name)` ve `join(active, name)`
icine akiyordu, dogrulama yoktu. Empirik dogrulandi: `badi skills add
../../<existing-dir>` `copySkill`'e ulasti cunku `isSkillCategory` resolved
yolu var olarak gordu. Saldirgan bir script keyfi dizinleri
`.claude/skills/`'e kopyalayip iceriklerini bir sonraki Claude Code
oturumuna sızdırabilirdi.

Fix: her isim `/^[a-z0-9][a-z0-9-]*$/` patten'inden (`isValidSkillName`,
export edildi) gecer. `/`, `\`, `..`, basta `.`, veya buyuk harf iceren
adlar `copySkill`, `removeSkill` ve `isSkillCategory`'de reddedilir.

#### O1 — `badi plugin install <source>` git argument injection

`git clone --depth 1 <source> <dest>` cagrisinda `-` ile baslayan herhangi
bir `source` git tarafindan flag olarak yorumlaniyordu. Vektor:
`--upload-pack=<command>` (git option injection) veya `-u <command>` keyfi
komut yurutebilirdi.

Fix: kosulsuz `source.startsWith("-")` reject + git argv'sine `--` ayraci
(defense-in-depth): `["clone", "--depth", "1", "--", source, dest]`.

#### O2 — `tests/cli.secret-scan.test.js` fixture'lari kendi tarayicisini tetikledi

`private-key`, `mongodb-uri` ve `postgres-uri` icin canonical sample
stringleri ham literal olarak depolaniyordu; `badi secret-scan` repo
working tree'de 3 self-finding dondurdu. CI gurultusu, gercek sizinti
maskeleme riski.

Fix: uc sample concat'a cevrildi (`"mongo" + "db://..."` vb.). Runtime
davranisi ayni; statik kaynak literal pattern'i artik icermez.

#### O3a — `badi tasarim export --write <path>` proje-koku scope yok

Kullanici `--write` yolu resolve sonrasi containment kontrol edilmiyordu;
proje koku disina yazma mumkundu.

#### O3b — `badi secret-scan --ignore-file <path>` / `--patterns <path>`

Ayni siniftan. Bir guvenlik araci keyfi mutlak yollari sessizce
okumamali.

Iki sinif icin: yeni `assertWithinProject(baseDir, candidate, flag)` /
`isWithinProject` yardimcisi. Yolu resolve eder, `relative()` `..` veya
`/` ile baslarsa hata atar.

#### D1 — `npm audit`: 3 moderate (yalniz dev bagimliligi)

3 moderate uyari `esbuild`'de (transitively `vite` → `vitepress`). Hepsi
dev-only — docs site build icin kullanilir, npm tuketicilerine
gonderilmez. `fixAvailable: false` upstream. Burada belgelenmis,
herhangi bir kod degisikligi yok; `vitepress` zincirinde fix gelince
cozulecek.

### Eklendi — `tests/security-hardening.test.js`

11 yeni regression testi: `isValidSkillName` positive/negative, CLI
path-traversal reject, plugin `--` flag reject, tasarim `--write` scope
guard, secret-scan `--ignore-file`/`--patterns` scope guard ve O2
meta-check (`badi secret-scan` repo'da 0 finding).

### Istatistik

- Test: 915 → 934 (+19: +8 help-doctor, +11 guvenlik sertlestirme)
- help-doctor: ilk calistirmada 16 dosyada drift → 2 gercek fix + 5
  allowlist girisi (her birinde `_why:`); 0 aciklanamayan drift.
- guvenlik sertlestirme: 5 dosya degisti (skills.js, plugin.js,
  tasarim.js, secret-scan.js, test fixture); fix sonrasi audit 0/0
  KRITIK/YUKSEK, ORTA→1, DUSUK→1 (npm audit dev-only)

## [1.28.0] - 2026-05-16

### Duzeltildi — secret-scan: kritik CI silent-pass

`/review` denetimi sonrasi yapilan empirik probe'lar (sandbox proje icine
planted sirlar) ile secret-scan'da bes gercek bug bulundu. Iki tanesi
merge-blocker kritik; bu duzeltmeler olmadan `badi secret-scan --format
json` calistiran bir CI pipeline'i sizdirilmis sirlara ragmen **yesil
gecerdi**.

**K1 — JSON modu kritik bulgularda exit 0 dondurmaya devam etti.** JSON
ciktisi yolu `process.exit(1)` cagrisindan once `return` ediyordu. Empirik
dogrulandi: Anthropic key planted → text mode `exit 1`, JSON mode `exit 0`.
`if ! badi secret-scan --format json` kosulu olan CI'lar KRITIK bulguya
ragmen success aldi.

**K2 — Dedup anahtari ayni masked prefix/suffix paylasan farkli sirlari
collapse etti.** Ilk/son 4 karakteri ayni olan iki gercek OpenAI key tek
bulguya dustu; ikinci sizinti sessizce silindi. `/tmp/badi-probe` icinde
empirik dogrulandi. Dedup anahtari artik dosya yolu + ham match icerir.

**Y1 — `statSync` sembolik link'leri takip etti** — cycle riski
(`node_modules/.cache -> ../`) ve proje-disi path traversal. Symlink'ler
artik `entry.isSymbolicLink()` early-continue ile kosulsuz atlanir; sayim
JSON ciktisinda `scanned.symlinksSkipped` olarak gozukur.

**Y2 — `github-classic` regex `[a-f0-9]{40}` her SHA-1 hash'e match etti.**
Kod yorumlarindaki her git commit hash'i DUSUK false-positive tetikledi.
GitHub classic token'lari 2021'de deprecate edildi; fine-grained
`github_pat_[A-Za-z0-9_]{82}` formati ile KRITIK seviyede degistirildi.

**Y3 — Test kapsami** 4'ten 51 teste cikti: K1/K2 regression guard,
symlink handling, `--git` history scan, her PATTERNS girdisi icin canonical
sample, dedup-collision empirik reproduction.

### Eklendi — secret-scan: yapilandirilabilirlik + seffaflik

- `--exit-code <critical|strict|never>` — acik CI sozlesmesi:
  - `critical` (default): KRITIK + YUKSEK → exit 1 (eski davranis, artik JSON'da da)
  - `strict`: herhangi bir bulgu → exit 1
  - `never`: rapor ver ama her zaman exit 0
- `--max-commits N` — git tarihce siniri (default 100). Kesim oldugunda
  stderr'e uyari basar (eskiden sessizdi).
- `--max-files N` — dosya tarama siniri (default 5000).
- `--ignore id1,id2,...` — virgul-ayrik pattern-id allowlist.
- `--ignore-file <yol>` — `.secretignore` formatinda dosyadan pattern-id
  yukle (CWD'deki `.secretignore` otomatik kesfedilir).
- `--patterns <yol>` — kurum'a ozel custom pattern'leri JSON'dan yukle
  (yerlesik 17 pattern ile birlestirilir).
- JSON ciktisi `scanned.totalCommits`, `scanned.truncated`,
  `scanned.symlinksSkipped` alanlarini ekledi.
- `--help` cikis kodlarini, her flag'i, kapsam-disi unsurlari (stash,
  reflog, packed-refs) belgeler.

### Degisti — secret-scan: ic yeniden duzenleme

- Pattern registry `lib/data/secret-patterns.js`'e externalize (canonical),
  yeniden kullanim + gelecekte kullanici ozelestirmesi mumkun.
- `runSecretScan` saf yardimcilara bolundu (`scanContent`, `dedupFindings`,
  `applyIgnore`, `groupBySeverity`, `computeExitCode`, `printText`,
  `printJson`, `parseArgs`) — dogrudan unit test icin export edildi.
- `MAX_FILE_SIZE_BYTES`, `MAX_COMMITS_DEFAULT`, `GIT_SHOW_MAX_BUFFER` gibi
  magic number'lar isimli sabite cevrildi.

### Degisti — `/security-scan` slash komutu

- Tipografi drift'i duzeltildi (`Bagiml ilik`, `konfigur asyon`, `Taramas i` vb.).
- Yeni flag'leri + CI exit-code sozlesmesini + kapsam-disi unsurlari belgeler.
- `/secret-scan` slash komutu benzer sekilde guncellendi.

### Kirici?

Bu teknik olarak additive bir surum — text mode exit-code davranisi
degismedi (KRITIK/YUKSEK → 1, default). **JSON modu always-0'dan text mode
ile ayni davranisa gecer**. Bug'a guvenen bir CI pipeline'i bu surumde
bulgu cikartmaya baslayacaktir; eski always-0 davranisi icin
`--exit-code never` kullanin.

### Istatistik

- Test: 868 → 915 (+47 secret-scan testi; yeni suite'te toplam 51)
- `lib/` icinde 4 dosya degisti; 1 yeni (`lib/data/secret-patterns.js`)
- `.claude/commands/` icinde 1 dosya degisti

## [1.27.1] - 2026-05-16

### Duzeltildi — CLI yuzeylerinde help eksikligi

`badi <cmd> --help` ciktilarinin derin denetimi uc tur eksiklik ortaya
cikardi; hepsi kapatildi.

- **Top-level `badi --help`**: `aso` / `market` / `tasarim` satirlari
  tek birlesik satir olarak basiliyordu cunku `console.log` tek cagriya
  uc argumanla veriliyordu (bosluk koyar, newline koymaz). Uc ayri
  cagriya bolundu. (`bin/badi.js`)
- **`badi commands --help`** (v1.26+): `route "<prompt>"` alt komutu,
  stdin formu, profil flag'leri (`--yes` / `--dry-run` / `--force` /
  `--verbose`) ve route flag'leri (`--top N` / `--inject` / `--json`)
  help metninde yoktu — sadece switch statement biliyordu. Help metni
  artik kodun kabul ettiklerini yansitir, bes ornek calistirma ve
  profil degisikliginde kullanici komutlarinin korundugu notu eklendi.
  (`lib/commands/commands.js`)
- **`badi skills --help`** (v1.20+): `--top N` ve `--json` route
  flag'leri belgesizdi; kategoriler dipnotu "v1.25 / 50 kategori"de
  donuktu — v1.27 artik 62 kategori (25 genel + 25 `pentest-*` + 12
  `expo-*`). Ikisi de guncellendi. (`lib/commands/skills.js`)

Davranis degisikligi yok — bu doc-string duzeltmeleri. Gercek alt-komut
ve flag parsing zaten calisiyordu; sadece help metni geride kalmis. Test:
868 hala yesil.

### Degisti — README drift

1.27 release notes tablosu test sayisini `805 → 815` olarak listelemisti
(typo — gercek sayi 868'e zipladi cunku PR #163'te 53 hook fail-safe
resilience testi eklendi). README hero satirlari hala "50 opt-in skill
kategorisi" ve "805 onaylanmis test" diyordu. `README.md` + `README.tr.md`
icindeki dort yer duzeltildi. Yeni "Profil Bazli Komutlar + Komut Router"
alt bolumu eklendi — `badi commands profile/route` uctan uca belgelenmis
oldu (v1.26 release dedicated bir README bolumu olmadan cikmisti).

## [1.27.0] - 2026-05-15

### Eklendi — expo-* skill ailesi (12 kategori, advisory)

Mobile development yasam dongusu skill ailesi: Expo + React Native cross-
platform workflow — proje kurulumdan App Store / Play Store release'e
kadar. 12 yeni opt-in kategori `expo-*` namespace altinda.

**Kapsam**: advisory only. Badi yapilandirma + komut sirasi + trade-off
rehberlik eder; gercek build/submit/update komutlarini kullanici calistirir.

#### Kategoriler (12)

- `expo-orchestrator` — workflow secimi (managed/bare/dev-client), proje
  kurulum, paket secimi, EAS hesap baglanti, release planlama, alt
  skill'lere yonlendirme.
- `expo-router` — file-based routing (`app/` dizini), `_layout.tsx`,
  dinamik route, parallel route, deep linking, prefetch, tab/stack/drawer.
- `expo-eas-build` — `eas.json` profilleri, credentials (iOS provisioning
  + push cert; Android keystore + service account), build cache, secrets.
- `expo-eas-submit` — App Store Connect + Google Play submit, metadata,
  build artifact secimi, review notlari, phased release.
- `expo-eas-update` — OTA update, channels, runtime versions, branch
  yonetimi, rollback stratejisi, embedded vs OTA payload.
- `expo-config-plugin` — `withInfoPlist`, `withAndroidManifest`,
  `withDangerousMod`, mod compose, plugin testing.
- `expo-prebuild` — managed → bare gecisi, `npx expo prebuild`,
  ios/android dizini sahipligi, `.easignore`, native upgrade disiplini.
- `expo-modules` — Expo Modules API (Swift/Kotlin), `expo-module-scripts`,
  `requireNativeModule`, async function, view modul.
- `expo-dev-client` — setup, build profili, custom dev menu, runtime
  version uyumu, EAS Update entegrasyonu.
- `expo-notifications` — push token, FCM + APNs credentials, kategoriler,
  action button, scheduled notifications, channels, permission akisi.
- `expo-app-config` — `app.json` vs `app.config.ts`, env vars + EAS
  Secrets, variantlar, plugin chain, slug/scheme/bundle/version disiplini.
- `expo-troubleshooting` — Metro cache, version mismatch
  (`expo install --check`, `expo-doctor`), Pod install hatalari, Gradle
  daemon, native module conflicts, EAS log okuma.

### Degisti

- `lib/skills/stack-map.js` — mevcut `expo` entry'si `expo-orchestrator` +
  `expo-app-config` + `expo-troubleshooting` onerecek sekilde genisledi.
  6 yeni detection entry: `expo-eas` (eas.json), `expo-router`,
  `expo-modules`, `expo-notifications`, `expo-dev-client`,
  `expo-config-plugin`.

### Duzeltildi — hook defensive fail-safe (#162)

Tum 13 `.claude/hooks/*.mjs` dosyasi artik top-level
`uncaughtException` + `unhandledRejection` handler kaydeder; runtime
hatasinda zorla `exit(0)` doner. Claude Code session'i artik gecici
hook hatalari icin "Failed with non-blocking status code" uyarisi
gostermez. Hata mesajlarini stderr'a goruntulemek icin
`BADI_HOOK_DEBUG=1` env ile calistir.

Bu fix Node v25.x'te Stop hook async invocation'inda goruldu raporlanan
modul cozumleme hatasini yumusatir. Not: bu fix runtime hata
toparlanmasini guclendirir ama entry-point yukleme hatalarini (orn.
eksik dosya) yakalayamaz; hook dosyalarinin var oldugunu dogrulamak
icin `badi doctor` calistir.

### Testler

- Test sayisi: **805 → 868 (+63)**, hepsi yesil.
- Yeni `describe("detectStack: expo-* family (v1.27)")` blok 10 test.
- Yeni `tests/hooks-failsafe.test.js`: her hook icin bos/bozuk/gecerli
  stdin'de exit 0 dogrulamasi + marker kontrolu (53 test).

### Vault

- Toplam opt-in kategori: **50 → 62**.

## [1.26.0] - 2026-05-15

### Eklendi — Profil bazli komut yonetimi + prompt-aware komut routing

Token verimliligi ve DX hijyeni release'i. Badi'nin 77 slash komutunu
prompt-aware ve profil etiketli hale getiren uc entegre degisiklik.

#### A. Session profilleri (commands-vault)

- `.claude/commands-vault/` paralel canonical komut deposu.
- `badi commands migrate` mevcut `.claude/commands/`'i vault'a kopyalar.
- `badi commands profile <core|dev|content|pentest|all>` aktif profili
  degistirir. Profil disindaki komutlari `.claude/commands/`'tan kaldirir
  (vault dokunulmaz); geri donmek icin `badi commands profile all`.
- 77 komut dort profile etiketli:
  - **core** (21): oturum, olcum, audit — her zaman aktif.
  - **dev** (39): gelistirme, devops, security, audit araclari.
  - **content** (17): sosyal medya, marka, icerik takvimi.
  - **pentest** (0): yetkili pentest engagement (gelecek).
- Kullanici tanimli komutlara (COMMAND_PROFILES'ta olmayan) dokunulmaz.

#### B. Top 10 komut slim

En sisman 10 komut mekanik refactor ile %30 azaltildi, bilgi kaybi yok:

- `gorsel-brief`, `video-senaryo`, `icerik-takvimi`, `system-audit`,
  `karousel`, `icerik-uret`, `marka-sesi`, `api-doc`, `playbook`,
  `project-architect`.

#### C. Prompt-aware komut routing

- `badi commands route "<prompt>"` keyword match ile komut skorlar.
- `--inject` flag'i hafif ipucu blob'u uretir (komut adi + 1 satir
  aciklama; match basina ~30-50 token, full SKILL.md gövdesinin ~1.3K
  ile karsilastir).
- `UserPromptSubmit` hook'u (`.claude/hooks/skill-router.mjs`) artik
  hem `skills route` hem `commands route` cagiriyor. Sonuc: prompt'ta
  bir konu gectiginde (orn. "deploy", "Instagram post") Badi ilgili
  komut(lar)i sessizce oneriyor, tam govdesini yuklemiyor.

### Notlar — Token ekonomisi duzeltmesi

`badi ai token` POTANSIYEL tavani raporlar (tum dosya boyutlari toplami),
gercek per-turn yuklenen token degil. Claude Code `.claude/commands/`'i
sadece slash invocation'da yukler; sistem prompt'una sadece kisa
aciklamalar girer. v1.26 ikisini de optimize ediyor:
- **Baseline**: profile switch kullanici disi komut aciklamalarini cikarir.
- **Invocation**: top 10 komut gövdesi %30 daha kucuk.
- **DX**: `/` menusu daha az kalabalik; sadece ilgili komutlar onerilir.

### Testler

- Test sayisi: **774 → 805 (+31)**, hepsi yesil.

## [1.25.0] - 2026-05-15

### Eklendi — pentest-* skill ailesi (25 kategori, advisory/defensive)

Yetkili penetration testing engagement disiplini icin **25 yeni opt-in
skill kategorisi**. Recon'dan rapor'a kadar tum engagement akisi:
scope declaration, OPSEC tagging, evidence chain of custody, MITRE
ATT&CK mapping, CVSS scoring, remediation roadmap.

**Onemli**: bu aile **advisory/defensive only** — live exploit yok,
payload crafting yok, C2 operasyon yok. Metodoloji, analiz, planning,
detection rule yazimi, raporlama dahildir. Aktif exploit icin baska
yetkili pentest tool kullanin.

Aile, [pentest-ai-agents] (MIT) projesinin engagement-disiplin modelini
(scope-guard, OPSEC tagging QUIET/MODERATE/LOUD, hard refusal listesi)
Badi opt-in skill vault formatina uyarlar.

[pentest-ai-agents]: https://github.com/0xSteph/pentest-ai-agents

#### Kategoriler (25)

**Orkestrasyon + planlama**: `pentest-orchestrator`, `pentest-engagement`,
`pentest-threat-model`, `pentest-opsec-evidence`

**Recon + degerlendirme**: `pentest-recon`, `pentest-bugbounty`,
`pentest-ctf`

**Domain metodoloji** (advisory): `pentest-web`, `pentest-api`,
`pentest-bizlogic`, `pentest-ad`, `pentest-cloud`, `pentest-mobile`,
`pentest-wireless`, `pentest-cicd`, `pentest-social`, `pentest-llm`,
`pentest-privesc`, `pentest-credentials`

**Defansif muhendislik**: `pentest-detection`, `pentest-forensics`,
`pentest-malware`, `pentest-stig`

**Zincir + rapor**: `pentest-exploit-chain`, `pentest-report`

#### Stack tespit entegrasyonu

`lib/skills/stack-map.js`'e 3 yeni entry — pentest engagement
artifact'lari icin:

- `pentest-engagement` — `scope.md` / `scope.txt` / `roe.md` /
  `findings.db` / `targets.txt` / `engagements/` / `evidence/` →
  orchestrator + engagement + report + threat-model + opsec-evidence
- `pentest-recon-output` — `.nmap` / `.gnmap` / `.nessus` uzantilari →
  orchestrator + recon
- `pentest-web-tooling` — `nuclei.yaml` / `nuclei-templates/` /
  `burp-project.json` → orchestrator + web + api + recon

Pentest engagement dizini icinde `badi skills detect` calistir, aile
manuel konfig olmadan oneriliyor.

#### Testler

`tests/stack-detector.test.js`'e 6 yeni test (scope file, engagements
dir, findings.db, .nmap output, nuclei config, negatif kontrol).

#### Vault buyuklugu

Vault 25 → 50 kategori. Tum `pentest-*` opt-in modelinde — aktive
edilene kadar sifir token maliyeti (`badi skills add pentest-<ad>` veya
`badi skills auto-install`).

## [1.24.0] - 2026-05-14

### Eklendi — `badi skills detect` + `badi skills auto-install` (#152)

[midudev/autoskills](https://github.com/midudev/autoskills)'ten esinlenen
**stack-bilen skill curation**. `badi skills` ailesi altinda iki yeni
alt-komut:

- `badi skills detect` — proje koku taranir (package.json deps, config
  dosyalari, dosya uzantilari, manifest anahtarlari, npm scripts),
  onerilen skill kategorileri listelenir. Read-only.
- `badi skills auto-install [--yes|--dry-run]` — detect + interaktif
  onay + opt-in aktivasyon. Idempotent; sadece zaten aktif olmayan
  kategorileri kopyalar.

Mimari notu: Badi'de zaten runtime auto-router var (`lib/skills-router.js`,
v1.20+) — her prompt'a gore skill secer. Bu surum onun karsiligi olarak
**install-time** katmani ekler. Auto-router "bu prompt'a hangi skill
uyuyor?" sorusuna cevap verir; `auto-install` ise "bu proje icin hangi
skill'leri kurulu tutmaliyim?" sorusuna. Iki katman bagimsiz.

Desteklenen stack'ler (35+): React, Vue, Svelte, Angular, Next.js, Nuxt,
Astro, Remix, Tailwind, shadcn/ui, React Native, Expo, Flutter, Swift,
Kotlin, Express, Hono, NestJS, Fastify, TypeScript, Go, Rust, Python,
Ruby, Prisma, Drizzle, Supabase, Stripe, Clerk, Better Auth, Vitest,
Jest, Playwright, Cypress, Docker, Terraform, GitHub Actions, Vercel
AI SDK, OpenAI, Anthropic, LangChain, Shopify, WooCommerce, Resend,
Nodemailer, Remotion.

### Guvenlik/UX sertlestirme — review bulgulari (#152)

PR icindeki `/review` 8 bulgu cikardi, hepsi merge oncesi kapatildi:

- Non-TTY `auto-install` `--yes` olmadan `exit 1` doner (eskiden sessiz
  `0` idi — CI bypass riski)
- "Stack tespit edildi ama vault'ta uygun kategori yok" ayri bir mesaj
  gosterir (eskiden yaniltici "tum skill'ler zaten aktif" diyordu)
- `configDirs` yeni alan, `configFiles`'tan ayri; root dizin eslesmesi
  `isDirectory()`, dosya eslesmesi `isFile()` ister (eskiden permissive
  `readdirSync`)
- `prisma` ve `.github` `configFiles`'tan (yanlis) `configDirs`'e tasindi
- `detectStack` `readdirSync(root)`'u cagri basina bir kez cache'ler
  (kural basina degil — ~80 → 1 syscall)
- Bos `Enter` artik otomatik onay yok; prompt `[e/H]` (default explicit
  no)
- Swift/Kotlin tespiti `.swift`/`.kt` root dosyasinin otesinde
  Podfile/Package.swift/AndroidManifest.xml + `ios/`/`android/` dizin

### Test

- Toplam: 727 → 768 (+41 yesil)
- `tests/stack-detector.test.js` (32 test) — birim: globToRegex,
  readPackageJson, matchAnyFile, evaluateDetect, detectStack 10 stack
  senaryosu + idempotency + configDirs/configFiles kind dogrulamasi
- `tests/cli.skills.auto.test.js` (9 test) — subprocess: detect,
  dry-run, --yes, idempotency, non-TTY exit-1, --yes+--dry-run,
  no-vault-match, help

## [1.23.0] - 2026-05-11

### Guvenlik — XSS guard + tooltip DOM API `badi kb graph` (#149)

`renderHtml` `JSON.stringify` ciktisini dogrudan inline `<script>` bloguna
gomuyordu. Bir markdown H1 basligi `</script>` icerirse script tag erken
kapanip DOM-XSS olusturabilirdi. Artik `<` karakteri Unicode escape ile
gizleniyor ve hover tooltip `innerHTML` yerine `textContent` + DOM API
kullaniyor. Regression test eklendi.

### Performans — `buildGraph` O(n²) → O(1) link cozumu (#149)

`resolveLink` her link icin tum dosya listesini tariyordu (`includes` +
per-call `basename` map). 1000+ dosyali workspace'lerde gorunur gecikme
yaratiyordu. `buildGraph` simdi basta `Set<file>` + `Map<basename → paths>`
on-hesaplamasi yapiyor, sabit zamanli lookup. Ayni pass'te `safeRead`
sonuclari da cache'leniyor — her dosya 2 kez yerine 1 kez okunuyor.

### Degistirildi — Review sertlestirmeleri (#149)

#147 review'sundan kucuk takipler:

- `gh` `spawnSync` `maxBuffer` 50 MB'a yukseltildi (default 1 MB idi)
- `detectRepo` tek regex'e indirildi, 6 variant testi eklendi
- `extractLinks` URL icinde nested paren tolere ediyor
  (`[w](https://x.com/Foo_(bar))` artik tek link)
- `subSync` dry-run notu header altina alindi
- `subSync` repo fallback string'i: `(otomatik tespit basarisiz)`

### Eklendi — `badi kb` bilgi grafigi (#12 MVP)

Yeni `badi kb` alt-komut ailesi. `.claude/` icindeki markdown link ve
wikilink desenlerinden yonlu graf insa eder:

- `badi kb graph` — `.claude/workspace/knowledge-graph.html` self-
  contained dosya uretir; vanilla SVG force-directed layout
  (drag-to-pin, mouse-wheel zoom, pan, hover tooltip). **Sifir CDN
  bagimliligi** — offline calisir.
- `badi kb backlinks <dosya>` — bir dosyaya gelen referanslar
- `badi kb orphans` — referans almayan dosyalar
- `badi kb stats` — toplam + en cok referanslanan + tur dagilimi

Wikilink (`[[dosya]]`, `[[dosya|alias]]`) ve markdown link
(`[m](./yol.md)`) yakalanir. Eksternal URL'ler (`https:`, `mailto:`,
`tel:`, `#`) ve anchor'lar atlanir. 11 dosya turu icin renk paleti
(memory, knowledge, workspace, agent, command, skill, output-style,
agent-memory, daily, adr, other).

Atlanan dizinler: `skills-vault`, `backups`, `node_modules`, `.git`,
`logs`. `knowledge-graph.html` git-ignored.

#12 scope'unda gelecek: `--topic` filtresi, `--open` tarayicida
otomatik ac, `--strict` kirik-link exit, incremental cache.

### Eklendi — `badi gh sync` GitHub issue → TaskBoard (#11 MVP)

Yeni `badi gh` alt-komut ailesi. Ilk komut `badi gh sync` acik GitHub
issue'larini (`gh` CLI uzerinden) cekip `.claude/workspace/TaskBoard.md`
dosyasina priority etiketlerine gore kategorize ederek senkronize eder:

- `priority:p1-high` → `## Bugun`
- `priority:p2-medium` → `## Bu Hafta`
- `priority:p3-large`, `priority:p4-future`, etiketsiz → `## Bekleyen Isler`

Idempotent — yeni issue yoksa tekrar calistirmak hicbir sey eklemez.
TaskBoard'daki manuel gorevler korunur. `--dry-run`, `--repo`, `--state`,
`--limit` destekli. Sifir runtime bagimlilik (kullanicinin halihazirda
sahip oldugu `gh` CLI'i kullanir).

#11 scope'unda gelecek MVP'lere: `badi gh pr draft`,
`badi gh release draft <surum>`, iki yonlu durum sync.

### Degistirildi — subLint refactor + subExport --write guard (#138)

`lib/commands/tasarim.js`:

- **`subLint`**: saf bir `resolveLintExit(stdout, status) -> code`
  fonksiyonuna + ince orchestrator'a bolundu. `process.exit` artik tek
  noktada cagriliyor. Davranis ayni; test edilebilirlik cok arti.
- **`subExport --write`**: empty-on-error guard. Alttaki paket non-zero
  status verir veya bos stdout dondurirse, hedef dosya **artik
  yazilmaz**. Onceden parsiyel/bos icerikli dosya diske basilabiliyordu.
  Komut artik paketin status'unu (veya bos stdout icin `1`) ile cikar
  ve stderr'a net mesaj basar.

### Eklendi — Tasarim + frontmatter test kapsami (#137)

- `tests/frontmatter.test.js` (12 test) — `parseFrontmatter` birim testleri:
  tipik kullanim, CRLF toleransi, URL/ratio degerler, edge case (bos
  string, kapatilmamis frontmatter, body trim).
- `tests/cli.tasarim-lint.test.js` (14 test) — `badi tasarim
  lint`/`export` wrapper'in error path'leri + yeni `resolveLintExit`
  davranis matrisi (8 case) + `--write` guard subprocess testleri (2 case).

Test: 642 -> 668 (+26). Lint: 0 issue.

### Degistirildi — Biome 2.4.14 -> 2.4.15 (#136)

Dependabot patch bump. `biome.json` `$schema` URL hizalandi.
Test'lerde gizli bir bug tespit edildi:
`tests/cli.hooks-node.test.js::branch-guard` testi ana repo cwd'sinde
calisiyordu, `main` branch'inde kendi kendini bloklar haldeydi.
Testler artik izole temp proje + `git init -b feature/test` ile
calisir.

## [1.22.1] - 2026-05-11

### Duzeltildi — Windows ESM URL scheme + chmod assertion (#126 phase 3)

Phase 2 sonrasi kalan iki Windows test failure kategorisi temizlendi:

**ESM URL scheme**: `tests/harness.test.js` icindeki iki dynamic import
Windows absolute path (`D:\...`) ile cagriliyordu. Node 22 ESM loader
reddediyor (`Received protocol 'd:'`). `pathToFileURL` ile `file://`
URL'e cevrildi.

**chmod assertion**: Eski test `install hook'lari +x yapar` chmod mode
bit'lerini kontrol ediyordu (Windows'ta no-op). Phase 2'de hook'lar
.mjs olduktan sonra +x bit zaten gerekmiyordu; test sadece dosya
varligini kontrol etmeye guncellendi (`statSync` import'u temizlendi).

### Eklendi — Windows kurulum bolumu (README) (#126 phase 4)

README.md ve README.tr.md'ye yeni "Windows install" bolumu eklendi:
- `npm install -g @fatihkan/badi` + `badi init --harness claude`
- `chcp 65001` ipucu (Turkce karakter destegi)
- WSL otomatik tespit notu

### Degistirildi — Bash hook'lari Node.js'e cevrildi (#126 phase 2)

Tum 13 hook script'i `.sh` -> `.mjs` cevrildi. Bash artik gerekli degil;
Windows kullanicilari WSL/Git Bash kurmadan hook'lari calistirabilir.

**Etkilenen dosyalar:**
- 13 yeni `.claude/hooks/<name>.mjs` (eski `.sh` dosyalari silindi)
- `lib/hooks/util.js` — paylasilan yardimcilar (readStdinJson, projectRoot,
  appendLog, writeDecision, truncateLog, vb.)
- `.claude/settings.json` — komutlar `bash X.sh` -> `node X.mjs`
- `lib/harnesses/{claude,cursor,gemini}.js` — `.sh` -> `.mjs` veya
  `.mjs|.sh` cift filtresi (geri uyumluluk)
- `tests/cli.hooks-node.test.js` — 22 yeni test (her hook icin smoke +
  contract). Eski `tests/hooks.test.js` silindi.
- `biome.json` — `package.json` icin 2-space override (npm konvansiyonu)

**Davranis korundu:**
- `guard-bash`: HARD_BLOCK / SOFT_BLOCK / LOG_WARNING uc katmanli izin
- `branch-guard`: main/master/release/* korumasi
- `completeness-gate`: gizli bilgi pattern'leri (Stripe, GitHub, AWS,
  Slack, JWT) + knowledge-base tamamlanmamis isaretler + memory.md 100
  satir + settings.json JSON dogrulama
- `dependency-audit`: 24 saat cache + lock dosyasi hash + npm/yarn/pnpm
- `session-reset`: dizin yapisini olustur + counter/marker temizligi +
  log rotasyonu
- `skill-router`: prompt -> eslesen skill SKILL.md govdesi context
  injection
- log-changes / log-failures / log-stop-verdict / track-usage / pre &
  post-compact: ayni kayit/temizlik akisi

**Test:** 624 -> 642 (+18 net, 22 yeni hook + bazi cross-platform fix)
**Lint:** 0 issue.

### Eklendi — Windows uyumluluk baseline'i (#126 phase 1)

`lib/platform.js` capabilities API + Windows Task Scheduler backend +
`badi doctor` Windows-aware bolum + CI `windows-latest` matrisi.

**`lib/platform.js`** — OS tespiti icin tek nokta:

```js
import { isWindows, bashAvailable, getOpener, getSchedulerKind, osSummary } from "./platform.js";
```

Disa acilan: `platform`, `isMac`, `isLinux`, `isWindows`, `isWsl()`,
`commandExists()`, `bashAvailable()` (WSL + Git Bash + native bash),
`getOpener()` (platforma uygun cmd-args), `getSchedulerKind()`,
`osSummary()`, `utf8Console()`, `utf8Hint()`.

**`badi doctor`** artik OS / bash / scheduler / UTF-8 durumunu yazar
ve Windows'ta bash yoksa uyari verir (hooks calismaz).

**Windows Task Scheduler** (`lib/schedulers/taskscheduler.js`) —
launchd/systemd ile ayni API'ye uyumlu adapter: `id`, `platform`,
`isAvailable`, `install`, `uninstall`, `isInstalled`, `describe`.
Windows'ta `pickScheduler()` tarafindan otomatik secilir.

**Dosya acici** (`lib/commands/icerik/ac.js`) — Windows `cmd /c start`
kullaniyor, sessizce dusmez.

**CI matrisi** — `.github/workflows/test.yml` artik ubuntu/macos
yaninda `windows-latest` icin de Node 20.x ve 22.x calistiriyor.

**Devam fazlari** (#126'da):

- Bash hook'larini Node.js'e cevirme (cross-platform calismasi icin)
- README Windows kurulum bolumu
- WSL/Git Bash olmayan kullanicilar icin Cmd/PowerShell hook fallback

## [1.22.0] - 2026-05-09

### Eklendi — `badi mcp serve` Model Context Protocol server (#120)

Badi artik kendisini stdio uzerinden MCP server olarak expose edebilir.
Disardaki AI client'lari (Claude Code, Cursor, Continue.dev, Claude
Desktop) `claude mcp add badi -- npx -y @fatihkan/badi mcp serve` ile
bagladiginda Badi tool ve resource'larini her oturumdan cagirabilir.

**Tools** (read-only, guvenli):

- `badi.skills.route` — verilen prompt icin eslesen skill'leri puanlar
- `badi.skills.list` — aktif (opt-in) skill kategorileri
- `badi.skills.available` — vault'taki tum skill kategorileri
- `badi.skills.inject` — eslesen SKILL.md govdelerini birlestirip dondurur

**Resources**:

- `badi://memory` — `.claude/memory.md`
- `badi://knowledge-base` — `.claude/knowledge-base.md`
- `badi://taskboard` — `.claude/workspace/TaskBoard.md`

```bash
# Tek seferlik kurulum (Claude Code)
claude mcp add badi -- npx -y @fatihkan/badi mcp serve

# Ya da snippet'i manuel yaz
badi mcp config > .mcp.json

# Acik tool/resource'lari incele
badi mcp tools
badi mcp resources
```

Sifir disa bagimlilik — JSON-RPC over stdio ~100 LOC ile elle implemente
edildi; `@modelcontextprotocol/sdk` (express + hono + zod baglar) gerekli
degil. MCP spec versiyonu `2024-11-05`.

### Eklendi — `outputstyle` ve `statusline` komutlari (#118)

Iki yeni opt-in komut Claude Code harness ozellestirmesi icin:

**`badi outputstyle`** — `.claude/output-styles/<name>.md` profilleri
yonetir. Claude Code icinde `/output-style <name>` ile aktive edilir. Uc
yerlesik profil: `terse` (kisa, gereksiz aciklama yok), `verbose` (detayli
gerekce + trade-off), `eli5` (basit dilde aciklama).

```bash
badi outputstyle available     # yerlesik profilleri listele
badi outputstyle add terse     # profili yukle
badi outputstyle list          # yuklu profilleri goster
badi outputstyle remove terse
badi outputstyle clear
```

Sonra Claude Code icinde: `/output-style terse`

**`badi statusline`** — `.claude/settings.json`'a `statusLine` alani
yazar ve `.claude/status-line/` altina helper scripti yerlestirir. Iki
yerlesik profil: `git` (branch + dirty mark), `skill-chip` (branch +
aktif skill sayisi).

```bash
badi statusline available
badi statusline set git
badi statusline list
badi statusline reset
```

Status line guncellemesini gormek icin Claude Code'u yeniden baslat.

### Duzeltildi — lint baseline + dep bump (#119)

- biome lint: 28 hata → 0; 6 `noAssignInExpressions` modern idyoma
  refactor edildi (`for (const m of str.matchAll(regex))`)
- biome.json schema 2.4.8 → 2.4.14 (CLI ile esit)
- @biomejs/biome 2.4.13 → 2.4.14
- vitepress 1.6.3 → 1.6.4
- Tests: 580 → 595 (15 yeni outputstyle + statusline icin)

### Notlar

- Bilesen sayisi: 79 komut (eski 77), 22 ajan, 13 hook, 25 skill
- 3 acik `npm audit` moderate (transitive `esbuild` via vitepress)
  duruyor — upstream "no fix available", sadece dev surumde

## [1.21.0] - 2026-05-03

### Eklendi — `seo-crawl-budget` skill (#109)

Yeni opt-in skill: dusuk rekabetli long-tail keyword'ler icin 6-24
saatte indexlenme metodolojisi. 20 makalelik kampanya, dongusel
ic-link matrisi, Search Console manuel tetikleme, 6 fazli yapi
(keyword uretimi, brief sablonlari, link matrisi, yayin takvimi,
GSC aksiyonlari, takip metrikleri).

[moneyvadi-prog/crawl-budget-manipulation](https://github.com/moneyvadi-prog/crawl-budget-manipulation)
(MIT, Gulsah Arslan) reposundan adapte edildi.

v1.20 auto-router ile entegre: `badi skills auto on` aktifken
"crawl budget", "long-tail", "search console", "indexleme",
"internal linking" gibi TR/EN trigger'lar prompt'ta gectiginde
SKILL.md govdesi otomatik enjekte edilir.

#### Kullanim — Otomatik mod (onerilir)

```bash
# Bir kerelik kurulum
badi skills auto on
```

Sonrasinda Claude Code icinde dogrudan istersin:

```
You ▸ Yeni blog yazilarim indexlenmiyor, crawl budget yonetimi nasil?
[Badi auto-router]
  - seo-crawl-budget (skor 12) — triggers: crawl budget, indexleme
Claude ▸ {SKILL.md gomulu} 20 makalelik kampanya planliyorum...
```

#### Kullanim — Manuel mod

```bash
badi skills available | grep seo-crawl-budget   # listede mevcut
badi skills add seo-crawl-budget                  # kalici opt-in
badi skills list                                  # aktif skill'leri gor
```

#### Kullanim — Tek seferlik (router olmadan, opt-in olmadan)

```bash
badi skills route --inject "long-tail keyword indexlenme problemi"
# SKILL.md govdesini stdout'a yazar
```

#### Skill ne uretiyor

Aktif olunca ajan asagidaki dosyalari onerir / sablon olarak verir:

```
seo-campaign-<slug>/
├── keywords-A.json          # 10 esit yayinlanan
├── keywords-B.json          # 10 zamanlanmis
├── briefs/                  # 20 makale brief'i
├── linking-matrix.md        # Dongusel ic-link grafi
├── publication-schedule.csv # Tarih + saat
├── search-console-checklist.md
└── tracking-template.md     # 14-28 gun metrik
```

**Yeni dosyalar**: `.claude/skills-vault/seo-crawl-budget/SKILL.md`.
Test: `tests/cli.skills-router.test.js` TR + EN trigger eslesme
case'leri (3 yeni test, 583 toplam).

Skill kategorileri sayisi: 24 -> 25.

## [1.20.0] - 2026-05-02

### Eklendi — otomatik skill router (`badi skills route` + `auto on/off`)

Prompt'a gore otomatik skill aktivasyonu. Vault'taki SKILL.md
aciklamalarindan keyword indeksi kurulur, kullanici prompt'una karsi
puanlama yapilir. UserPromptSubmit hook'u ile entegre olunca prompt
tipine gore eslesen skill'lerin govdesi her turun context'ine inject
edilir (filesystem yazma yok).

```
badi skills route "SEO icin schema markup ekle"   # eslesenleri puanla
badi skills route --inject "..."                   # SKILL.md govdesi yazar
badi skills auto on                                # hook'u aktif et
badi skills auto off                               # kapat
badi skills auto status                            # durum
```

**Skor formulu**: trigger token (`triggers on:` listesi) eslesmesi 3x,
description token eslesmesi 1x. Default `minScore=2`, top 3 skill.
TR + EN stopword filtresi yanlis match'i azaltir.

**Opt-in**: `badi skills auto on` settings.json'a UserPromptSubmit
hook ekler. Hook prompt'u okur, eslesen skill'lerin SKILL.md
govdesini additionalContext olarak verir. Token vergisi sadece
eslesme aninda — kisa prompt veya match yoksa hook sessizce gecer.

**Yeni dosyalar**: `lib/skills-router.js`,
`.claude/hooks/skill-router.sh`, `tests/cli.skills-router.test.js`
(22 test). doctor yeni hook'u denetliyor.

### Eklendi — `badi market gaps` (#84 phase 2)

Mevcut market sinyallerini cross-pozisyonlayan yeni `gaps` alt-komutu:

```
badi market gaps 284882215
badi market gaps 284882215 --query "facebook alternative" --json
```

Her cross-rakip sikayet kodu icin
`gapScore = coverage% * volume * (1 - difficulty/100)` hesaplanir;
`--query` verildiginde Reddit demand ile carpilarak skor zenginlesir.
Her bulgu coverage yuzdesi (kac rakip etkilenmis), volume (negatif
yorum sayisi), severity (`HIGH`/`MEDIUM`/`LOW`) ve tek satirlik
rationale icerir.

Cikti gapScore azalan sirada — en ust girisler "bu pazar dilimi
yaygin olarak yetersiz hizmet alan bir ihtiyaç tasiyor" sinyalinin
en gucludu. `--json` modu yapilandirilmis raporu yazar (hedef +
difficulty + demand + siralanmis bulgular).

#84 Phase 2'nin ucuncu yetenegi de boylece kapaniyor. SensorTower
revenue (#84-1) hala paid API'ye bagli; `gaps` ona bagimli degil.

## [1.19.0] - 2026-05-02

### Eklendi — `badi market wishlist` (#84 phase 2)

Demand × supply matrix icin yeni alt-komut:

```
badi market wishlist "habit tracker"
badi market wishlist "ai journaling" --json --days 60
```

Talep sinyali: Reddit anonim JSON araması (API anahtari gerekmez,
varsayilan son 30 gun). Arz sinyali: App Store araması sonuc sayisi.
Matrix dort kadrana ayrilir: `BLUE_OCEAN` (yuksek talep × dusuk arz),
`COMPETITIVE`, `NICHE`, `SATURATED`.

`--json` bayragi yapilandirilmis rapor cikarir (top post + subreddit
ornekleri + top app'ler rating ve sayisi ile) — diger araclara
borulamak icin.

Phase 2'nin ucunden ikincisi. SensorTower revenue (#84-1) paid API
erisimine takili; opportunity gaps cross-analysis (#84-3) takip eder.

## [1.18.0] - 2026-05-02

### Eklendi — agent frontmatter audit (#90)

21 ajanin tumune acik `permissionMode: default` eklendi. 15 read-only/
danisman ajan (archaeologist, api-designer, architecture-advisor,
debt-collector, error-whisperer, migration-pilot, onboarding-sherpa,
performance-profiler, pr-ghostwriter, refactoring-advisor, rubber-duck,
security-scanner, test-strategist, unsticker, yak-shave-detector)
artik `disallowedTools: [Write, Edit, NotebookEdit]` tasiyor — Claude
Code 2.1.119+ headless/`--print` calistirmalarinda bu alanlar uygulandigi
icin defense-in-depth saglaniyor.

`tests/agent-frontmatter.test.js` her calismada politikayi dogruluyor
(21 ajan icin 122 assertion).

### Eklendi — `badi tasarim` Phase 2 (#85)

- Yeni `tasarim-kurator` ajani — marka kimligi, renk psikolojisi,
  tipografi karakteri ve bilesen kararlarini sorgulayan interaktif
  DESIGN.md ureticisi (rationale dolu cikti)
- Yeni `design-tokens` skill'i (vault) — aktif oldugunda UI/bilesen/
  gorsel ureten ajanlar projedeki DESIGN.md frontmatter'ina danisarak
  canonical token'lari kullanir, ad-hoc deger uretmez
- `visual-director` artik DESIGN.md delegasyonu yapiyor: token'lari
  `design-tokens` skill'i uzerinden okur, marka drift uyarilarini
  yuzeylere cikarir, yeni renk/tipografi kararlarini
  `tasarim-kurator`'a devreder

Skill opt-in (v1.17 modeline uygun). Aktif et:
```
badi skills add design-tokens
```

## [1.17.0] - 2026-04-29

### Degisen — opt-in skill modeli (BREAKING)

Skill'ler artik otomatik yuklenmiyor. 23 skill kategorisinin tumu
`.claude/skills-vault/` dizinine tasindi (Claude Code bu dizini
taramaz). Aktif `.claude/skills/` klasoru bos baslar; kullanici
yeni `badi skills` komutuyla istedigi skill'leri secer.

**Neden:** 23 skill kategorisini otomatik yuklemek, hicbiri
kullanilmasa bile her tur ~10-15k token maliyeti getiriyordu.
Opt-in modeli bu maliyeti varsayilan olarak sifira indirir,
kullaniciya kontrol verir.

**Plugin yolu da `skills` alanini kaldirdi** (`plugin.json`).
Plugin kullanicilari npm CLI'sini de kurarsa `badi skills` ile ayni
opt-in akisini yasayabilir — plugin artik hicbir skill gondermiyor,
plugin kullanicilari icin de auto-load vergisi yok.

### Eklenen — `badi skills` komutu

```
badi skills                  # durum tablosu + interaktif picker
badi skills available        # vault'taki tum skill'ler
badi skills list             # aktif skill'ler
badi skills add <ad…>        # bir veya birden fazla aktif et
badi skills remove <ad…>     # aktif degil yap
badi skills clear            # tum aktif skill'leri sifirla
badi skills reset            # clear ile ayni
```

Interaktif mod (sadece TTY) numarali kontrol listesi gosterir;
`1,3,5-7`, `all`, `none` gibi secimler kabul edilir ve aktif kume
tek seferde guncellenir.

### Goc notlari

Mevcut kurulumlar korunur: update yolu `.claude/skills/`'i
kullanici verisi olarak isaretler, oradaki tum dosyalar oldugu gibi
kalir. Yalin varsayilana gecmek icin: `badi skills clear` ve
ardindan `badi skills add <yalniz ihtiyac duyulanlar>`. Token
analizi (`badi ai token`) vault boyutunu "Vault (yuklenmez)" olarak
ayrica raporlar — kazanci gormek icin kullanin.

## [1.16.5] - 2026-04-29

### Eklenen — plugin seviyesi guvenlik hook'lari

Claude Code plugin yolu artik `plugin.json` icinde inline olarak iki
evrensel guvenlik hook'u tasiyor —
`/plugin install badi@badi-marketplace` artik kullanicilara npm
yoluyla ayni Bash seviyesi korumalari saglıyor:

- **`guard-bash.sh`** (PreToolUse, matcher `Bash`) — yikici komut
  desenlerini bloke eder (`rm -rf /`, main/master'a force-push,
  `chmod 777`, `curl | bash`, secret exfiltration, `dd of=/dev/`
  vb.). Uc kademeli: hard-block, prompt, izin.
- **`branch-guard.sh`** (PreToolUse, matcher `Bash`) — `main` /
  `master` / `production` dallarinda dogrudan `git commit`'i ve
  `main` / `master` / `release/*` dallarinda
  `git push --force`'u reddeder. Feature dallarina push gecer.

Hook'lar script'leri `${CLAUDE_PLUGIN_ROOT}/.claude/hooks/`
uzerinden cagirir, plugin cache'inden kullanicinin proje
yapisindan bagimsiz olarak dogru cozulur.

### Bilincli olarak atlananlar

Proje-state hook'lari (`pre-compact-handoff`, `post-compact-resume`,
`session-reset`, `track-usage`, `log-*`, `backup-before-write`,
`completeness-gate`, `dependency-audit`) npm-only kaliyor. Yazilabilir
proje-local `.claude/` agacina (memory.md, TaskBoard.md, logs/,
backups/) bagimlilar — plugin cache bunu sunamaz. Tum hook setini
isteyen plugin kullanicilari `npx @fatihkan/badi init` ile alabilir.

## [1.16.4] - 2026-04-29

### Eklenen — Claude Code plugin dagitimi

Badi artik mevcut npm yoluna ek olarak Claude Code plugin olarak da
kurulabilir:

```
/plugin marketplace add fatihkan/badi
/plugin install badi@badi-marketplace
```

`.claude-plugin/` altinda iki yeni manifest:

- `plugin.json` — 21 ajan (`./.claude/agents/*.md`), komutlar
  (`./.claude/commands`) ve skill'leri (`./.claude/skills`) custom
  path'lerle deklare ediyor; mevcut `.claude/` agaci kanonik kaynak
  olarak kaliyor, hicbir kopya yok. `agents` alani schema'da dizin
  path'i kabul etmedigi icin 21 ajan dosyasi tek tek listelendi.
- `marketplace.json` — `badi-marketplace` adi altinda tek-plugin
  marketplace girdisi (category: productivity, strict: true).

Iki manifest da `claude plugin validate`'den yesil gectti. Gercek
Claude Code oturumunda end-to-end smoke-test yapildi:
`marketplace add fatihkan/badi` → `install badi@badi-marketplace`
plugin cache'e tam ajan/komut/skill agaciyla v1.16.3'i indirdi.

`.claude-plugin/` `package.json#files`'a eklendi — npm tarball'i da
manifest'leri tasiyor, tek checkout iki dagitim kanali besliyor.

### Dagitim kapsami

| Bilesen | Plugin (`/plugin install`) | npm CLI (`npx @fatihkan/badi init`) |
|---------|:--------------------------:|:----------------------------------:|
| 21 ajan | ✓ | ✓ |
| 77 slash komut | ✓ | ✓ |
| 23 skill kategorisi | ✓ | ✓ |
| 12 otomasyon hook'u | — | ✓ |
| Multi-harness compiler (Cursor / Gemini CLI) | — | ✓ |
| `badi` CLI takim aletleri (icerik / market / tasarim / publish / schedule / list / stats / doctor) | — | ✓ |

Hook'lar npm-only kaliyor cunku plugin cache yazilabilir bir
`.claude/` agaci sunmuyor (plugin icerigi read-only ve kullanicinin
projesinden ayri cache'leniyor).

## [1.16.3] - 2026-04-29

### Degisiklik — kesfedilebilirlik

npm ve GitHub yuzeylerinde Ingilizce-oncelikli metadata, ayrica
Anthropic Claude Opus 4.7 ve Sonnet 4.6 modellerine acik referans —
arama gorunurlugunu genisletmek icin.

- `package.json` description Ingilizceye cevrildi, marka + model
  versiyonlari dahil edildi.
- `package.json` keywords SEO icin secildi: dar terimler
  (`turkish`, `business-operating-system`) atildi; `anthropic`,
  `claude`, `claude-opus`, `claude-sonnet`, `ai-agents`, `subagents`,
  `cli`, `developer-tools`, `security-scanner`, `owasp`,
  `code-review`, `cursor`, `gemini-cli` eklendi (toplam 20).
- README hero paragrafi (EN + TR) Anthropic + Claude Opus 4.7 /
  Sonnet 4.6 + multi-harness vurgusuyla yeniden yazildi.
- GitHub repo description + topics API uzerinden guncellendi: 6
  dusuk-deger topic atildi (`typescript`, `nodejs`, `npm-package`,
  `workflow-automation`, `open-source`, `security-scanning`),
  11 yuksek-deger topic eklendi.

### Duzeltme — sayim drift'i

CLAUDE.md ve README dosyalari farkli bilesen sayilari soyluyordu.
Filesystem'e karsi cross-check ile su sayilarda standartlasildi:

- 21 ajan (`.claude/agents/*.md`)
- 77 komut (`.claude/commands/*.md`)
- 12 hook (`.claude/hooks/*.sh`)
- 23 skill kategorisi (`.claude/skills/*/`)
- 398 test

CLAUDE.md hero "50 komut, 21 beceri kategorisi" diyordu; README
tablosu "25 skill kategorisi" / "395 test" yaziyordu.

### Duzeltme — node badge

README.md ve README.tr.md badge'i `node >=18` diyordu fakat
`engines.node` v1.13'ten beri `>=20.11.0`. Badge artik tutarli.

## [1.16.2] - 2026-04-26

### Duzeltme — guvenlik

Tek PR'da 8 acik CodeQL alarmi (1 yuksek-onem hata + 7 uyari)
kapatildi. Ozet:

- `domain.js`: strict-first TLS baglantisi — sadece bilinen cert
  dogrulama hatalarinda (suresi dolmus, self-signed, hostname
  uyumsuz) insecure fallback'e gec. Donen veride yeni
  `validForDomain` flag'i, `badi ssl-check` ciktisina yeni kontrol
  satiri olarak yansidi.
- `skills-bundler.js#formatScalar`: backslash artik double-quote'tan
  once escape ediliyor — Windows yollari ve regex-literal iceren
  string'ler kayipsiz round-trip yapiyor.
- `seo.js#countWords`: regex bazli script/style strip yerine (CodeQL
  surekli yeni bypass'lar buluyordu) `node-html-parser` DOM agacina
  gecildi. Yeni runtime bagimliligi ama tum sanitization siniflari
  cozumlendi.
- `plugin.js`: `source.includes("github.com")` yerine
  `new URL(source).hostname` exact match — `evil.com/?github.com=1`
  artik GitHub URL sayilmiyor.
- `.github/workflows/test.yml`: `permissions: { contents: read }`
  eklendi (diger 4 workflow zaten explicit permissions iceriyordu).

`.claude/memory.md`'ye yeni kural eklendi: HTML processing icin
sanitization veya text extraction parser kullanmali, regex degil.

### Duzeltme — `badi tasarim`

`badi tasarim` (v1.16.0) manuel smoke-test'i uc kullanilabilirlik
sorunu ortaya cikardi. Hepsi bu hotfix'te kapatildi; testler
395 → 397.

- **Lint exit code bulgulari yansitiyor.** `badi tasarim lint`
  bulgular oldugu halde exit 0 donduruyordu — CI/automation icin
  sessiz hata. Artik JSON ciktisi parse ediliyor; `summary.errors > 0`
  ise exit 1.
- **`--write` flag'i export icin.** `badi tasarim export` ciktiyi
  dosyaya yonlendirmenin yolu yoktu (sadece stdout). `--write <yol>`
  eklendi.
- **Help metni netlestirildi.** `--out` aciklamasi artik bunun
  DESIGN.md dosya yolu oldugunu belirtiyor (init: yazma hedefi;
  lint/show/export: kaynak). Onceki "Cikti dosya yolu" ifadesi
  yaniltici idi.

Iki upstream sorunu acik kaldi (GitHub issue olarak dosyalandi, bu
repoda cozulemez):
- `@google/design.md@0.1.1` lint, varsayilan `badi tasarim init`
  iskelesinde `raw.match is not a function` firlatiyor.
- `@google/design.md@0.1.1` export ayni iskelet icin bos token
  kategorileri donduruyor — ayni parse defekti.

## [1.16.0] - 2026-04-26

### Eklenen — `badi tasarim`

Gorsel kimlik komutu. #58 kapanir. Google'in `@google/design.md`
CLI'sini (pinned `0.1.1`, npx ile) lint/export icin sarar; init/show
yerel.

Alt komutlar:
- `badi tasarim init [--ornek <ad>] [--out PATH] [--force]` — yeni
  `DESIGN.md` olustur (frontmatter tokens: colors / typography /
  spacing / radius / elevation / components + 8-bolum prose iskelet).
  `--ornek` ile upstream ornek stub'i.
- `badi tasarim lint [--strict]` — `@google/design.md lint` ile
  dogrula.
- `badi tasarim export --format tailwind|dtcg [--out PATH]` — Tailwind
  config veya DTCG JSON token export.
- `badi tasarim show [--tokens|--prose]` — frontmatter, prose veya
  ikisi (varsayilan).

Varsayilan yer: `.claude/workspace/DESIGN.md`. Ilk npx cagrisi internet
gerektirir; sonraki cagrilar cache.

### Testler

379 → 395 (+16).

## [1.15.3] - 2026-04-26

Dokumantasyon cilasi. Kod veya test degisikligi yok.

## [1.15.2] - 2026-04-26

Dokumantasyon cilasi. Kod veya test degisikligi yok.

## [1.15.1] - 2026-04-26

Dokumantasyon cilasi. Kod veya test degisikligi yok.

## [1.15.0] - 2026-04-26

### Eklenen — `badi market`

App Store pazar arastirmasi komutu. MVP kapsam: rakip kesfi + coklu
bolge yorum aggregation + 11-kod sikayet kategorize + zorluk skoru
(BLUE_OCEAN / COMPETITIVE / HARD / SATURATED).

Alt komutlar:
- `badi market <appId>` — tam rapor (5-asama pipeline)
- `badi market discover <appId>` — rakip kesfi (genre filtreli)
- `badi market reviews <appId>` — coklu bolge yorum + rating dagilimi +
  sikayet kategorileri
- `badi market difficulty <appId>` — 0-100 skor + kategorik verdict

Bayraklar: `--country <c1,c2,...>`, `--pages <N>`, `--limit <N>`. API
anahtari gerekmez (iTunes Lookup, iTunes Search, Apple RSS).

Yeni `lib/market-helpers.js`: 6 helper. Mevcut `aso-helpers.js`'i
yeniden kullaniyor (iTunes API yuzeyi icin).

### Faz 2 (ayri issue'lar, 1.15.0 disinda)

- SensorTower revenue scrape (gercek $/indirme)
- Wishlist demand×supply matrix (`✓✓✓ eksik` / `✓✓ buggy` / `✓ var ama
  kötü` / `✓✓✓ var` notasyon)
- Opportunity gap raporu (sikayet ∩ wishlist + verbatim alintilar)
- `--format json` (otomasyon)
- Bolge-bilincli zorluk (US vs TR vs JP)

### Testler

359 → 379 (+20).

## [1.14.1] - 2026-04-26

CI / engines bump. Runtime kod degisimi yok.

### Degisti
- **CI matrisinden Node 18 cikarildi.** `tests/cli.*.test.js` (14
  dosya) ve `scripts/enrich-skills.js` `import.meta.dirname`
  kullaniyor — Node 20.11+ ozelligi. Node 18 satiri bu dosyalar icin
  sessizce kiriliyordu; matris bumped'i kalan suite'i temizliyor.
- **`engines.node` `>=20.11.0`'e bumped** (eskiden `>=18.0.0`).
  Paket metadatasi gercek runtime gereksinimine hizali.
- README kurulum talimatlari Node 20.11+ gerektirecek sekilde
  guncellendi.

### Notlar
- Production CLI yuzeyi (`bin/badi.js`, `lib/`) zaten cross-version
  guvenli `fileURLToPath(import.meta.url)` paternini kullaniyor;
  Node 20+ kullanicisi etkilenmiyor. Node 18 kullanicilari test
  suite'ini hicbir zaman calistiramazdi ama CLI calisiyordu.

## [1.14.0] - 2026-04-26

**Skill ekosistemi MVP.** Issue #56 (skill-bundle altyapisi) ve #57
(badi-discipline davranissal skill) kapaniyor.

### Eklenen — Skill bundle pipeline

- `lib/skills/schema.js` — Badi skill bundle frontmatter validator'i.
  Iki mod: warn (varsayilan) ve strict (CI).
- `lib/harnesses/skills-bundler.js` — `.claude/skills/<name>/` →
  `<target>/skills/<name>/` compile eder. Eksik frontmatter
  alanlarini otomatik doldurur, `references/` alt dizinini kopyalar,
  router skill uretir (kategoriye gore gruplanmis liste).
- `badi publish --skill-bundle [--target] [--source] [--strict]
  [--dry-run]` — bundler'i publish orkestratorune bagliyor.
- `scripts/enrich-skills.js` + `scripts/skill-descriptions.json` —
  source `.claude/skills/<name>/SKILL.md` dosyalarini in-place
  zenginlestiriyor. Idempotent.
- 23 `.claude/skills/<name>/SKILL.md` dosyasi tam Badi skill bundle
  frontmatter'ina sahip.

### Eklenen — `badi-skills` bootstrap kit

- `_bootstrap/badi-skills/` — ayri `badi-skills` GitHub repo'su icin
  bare skeleton. LICENSE, README (skills CLI / Claude Code marketplace
  / Cursor Remote Rule / OpenAI Codex install rehberi), CLAUDE.md +
  AGENTS.md, `.claude-plugin/plugin.json`, `.cursor-plugin/manifest.json`,
  `.github/workflows/validate.yml` (CI ana repo'dan schema'yi cekiyor
  ve strict modda dogruluyor).

### Eklenen — `badi-discipline` davranissal skill

- 8 ilke: Think Before Coding, Simplicity First, Surgical Changes,
  Goal-Driven Execution, Yak-Shave Detection, TaskBoard Discipline,
  Knowledge-Base Source Requirement, Destructive Action Gate.
- 4 progressive-disclosure references.
- SKILL.md preamble tradeoff notunu acikca tasiyor:
  "These are prompt-level guidelines, not enforcement."

### Testler

- 307 → 359 (+52).

## [1.13.2] - 2026-04-25

v1.13.1 sonrasi kod incelemesinden cikan 7 bulguyu tek hotfix'te kapatir.

### Duzeltildi
- **Yerel-saat "bugun" hesabi.** `badi icerik durum` ve `badi icerik kapat`
  bugun sayisini `mtime.toISOString()` (UTC) ile yerel `getDateString()`
  arasinda kiyasliyordu. UTC siniri yerel sinirla farkliysa (ornek: UTC+3
  saat 01:00) "bugun" yanlis sayilirdi. Artik yerel `startOfToday`
  karsilastirmasi.
- **`runTemplate` switch** olası tip drift'ine karsi `default: throw` ile
  korundu. `TEMPLATE_TYPES` listesi switch ile esitsiz olursa erken
  patliyor (uretilen dosya bos icerikle yazilmiyor).
- **`badi icerik` bilinmeyen subcommand mesaji** sadece template-tiplerini
  degil, oturum komutlarini (`list`, `basla`, `durum`, ...) da gosteriyor.
  Toplam 21 gecerli komut listeleniyor.

### Yeniden Duzenlendi
- `lib/commands/icerik.js` shim'i kaldirildi; `bin/badi.js` artik
  `lib/commands/icerik/index.js`'i dogrudan import ediyor (gereksiz
  indirection silindi).
- `lib/commands/agent.js` `subInstall` yorumu shell-watcher onayinin
  *neden* gerekli oldugunu anlatiyor.

### Testler
- 307/307 yesil — davranis korundu.

## [1.13.1] - 2026-04-25

### Duzeltildi — `badi agent`
- **`agent install` onay prompt'u sahteydi.** Watcher'da `shell` kontrolu
  varsa, install "kayit edilsin mi?" yaziyor ama hicbir input beklemiyordu.
  Sonra her halukarda install ediyordu. Artik gercekten `y/N` bekliyor.
  Scripted kullanim icin `--yes` / `-y` bayragi.
- **`agent install <yok>` ve `agent tail <yok>` ham `WatcherError` stack
  trace firlatiyordu.** Ikisi de artik temiz `Watcher yok: <yol>` veriyor
  ve `1` ile cikiyor.

### Yeniden Duzenlendi
- `lib/commands/icerik.js` 1667 satirlik tek if-chain idi (13 alt komut).
  `lib/commands/icerik/` altinda alt-komut basina modullere bolundu
  (issue #41). `icerik.js` 1-satirlik re-export shim oldu — geriye
  uyumluluk icin tutuldu, v1.13.2'de tamamen kaldirildi.

### Testler
- 304 → 307 (+3): yardim ciktisinda `--yes`, install/tail icin eksik
  watcher temiz hata. +3 sayisi tamamen `agent.js` cilasindan; icerik
  refactor'u test-degisikligi getirmedi.

## [1.13.0] - 2026-04-24

### Eklenen — Arka Plan Agent'lar (issue #55)

Badi artik **arka plan watcher** (takipci) sistemine sahip. Kullanici `.claude/watchers/` dizininde YAML frontmatter'li watcher'lar tanimlayip, OS-native bir scheduler'da calistirabilir. Ureten raporlar bir sonraki `/start` oturumunda brifing'e otomatik dusuyor.

Yeni komutlar:
- `badi agent create <isim> [--template project-health|deploy-watchdog]` — watcher iskelesi.
- `badi agent list` — kurulu watcher'lar + scheduler durumu.
- `badi agent run <isim>` — manual calistirma (gelistirme icin).
- `badi agent install <isim> [--scheduler launchd|systemd|cron] [--dry-run]` — en uygun OS scheduler'ina kayit.
- `badi agent uninstall <isim>` — scheduler kaydini kaldir (watcher `.md` kalir).
- `badi agent tail <isim> [-n N]` — raporun son N satiri.
- `badi agent status [--since 24h|7d] [--format text|json]` — tum watcher'lardan son N saatlik ozet.
- `badi agent remove <isim>` — tam temizlik (scheduler + watcher dosya).

### 5 yerlesik watch tipi

| Tip | Ne kontrol eder |
|-----|-----------------|
| `git` | `git log` (`last-N-commits` / `since:<ref>` / `all`), regex pattern eslesmesi |
| `shell` | Rastgele komut + `alert_on: exit-nonzero / stdout-match:<re> / stderr-match:<re>` + timeout |
| `file` | Dosya degisimi (mtime+size) ve `package.json` dependency-added/removed |
| `log` | Offset takibi ile tail, `new-entry` veya `pattern-match:<re>` |
| `http` | HEAD/GET + SSRF guard, `status-nonok`, `latency>Ns`, `body-match:<re>` (`|` ile kompozit) |

### 3 OS scheduler adapter'i

- **launchd** (macOS) — `~/Library/LaunchAgents/com.badi.watcher.<isim>.plist` + `launchctl bootstrap/bootout`.
- **systemd** (Linux) — `~/.config/systemd/user/badi-watcher-<isim>.{service,timer}` + `systemctl --user enable --now`.
- **cron** (universal fallback) — marked satirlar kullanicinin crontab'inda.

`pickScheduler()` platforma gore secer; `--scheduler` bayragi override eder; `--dry-run` plani + tam unit icerigi diske yazmadan gosterir.

### /start entegrasyonu

`/start` artik gunluk brifingten once `badi agent status --since 24h` cagiriyor. Son 24 saatte uyari varsa Brifing blogunda "Watcher" satirina ekleniyor, Claude uyari ozetini soruyor.

### Yerlesik template'lar

- `.claude/watchers/project-health.md` — git + npm test + package.json + failures log (15 dk).
- `.claude/watchers/deploy-watchdog.md` — http health + deploy error log (5 dk, varsayilan `active: false` — URL'i doldurup true yap).

### Teknik
- Yeni `lib/watchers/{index,parse}.js` + `lib/watchers/types/{git,shell,file,log,http}.js`.
- Yeni `lib/schedulers/{index,launchd,systemd,cron}.js`.
- Yeni `lib/commands/agent.js` + `bin/badi.js` entegrasyonu.
- `tests/watcher.test.js` icinde 38 yeni test (parse 13, types 10, schedulers 5, runWatcher e2e 2, agent CLI 6 + vb.).
- Toplam suite: **304/304 yesil** (266 → 304).

### Guvenlik notlari
- `type: shell` watcher'lar rastgele komut calistirir. Install akisi TTY modunda uyari yazar. `.claude/watchers/*.md` dosyalari guvenilir kabul edilmeli — 3. parti watcher'i korukoru kurma.
- `http` tipi `validateUrl()` (helpers.js) ile SSRF guard'dan geciyor — localhost / private IP bloklu.
- Scheduler unit dosyalari kullanici scope'unda kurulur (sudo gerekmez). `cron` sadece kullanici crontab'ini duzenler.

## [1.12.1] - 2026-04-24

Release sonrasi code review hotfix'i. v1.12.0 incelemesindeki 10 bulgunun hepsi tek PR'da kapandi.

### Duzeltildi — Yuksek

- **Test izolasyonu** — `preferences.js` artik `BADI_PREFS_HOME` (base dizin) ve `BADI_PREFS_PATH` (tam override) env var'larini okuyor. Onceden test harness'i tarafindan gecen env var no-op idi; `--no-save`'i unutan bir test gercek `~/.config/badi/preferences.json`'a yazardi.
- **Non-TTY sessiz kayit** — `badi init`, `--harness` bayragi yoksa ve headless calistirilmissa artik `defaultHarness` preferences'a yazmiyor. CI pipeline'lari yanlislikla bir harness secimi sabitleyemez.

### Duzeltildi — Orta

- **Cursor icerik donusumu** — Her Cursor hedefli dosya (`.cursor/commands/*.md` ve `.cursor/rules/badi-main.mdc`) artik Claude-specific path referanslari (`.claude/hooks/`, subagent, skill) hakkinda uyari iceren bir preface ile baslar. Govde 1:1 korunur; preface idempotent (install'u tekrar calistirinca cift eklenmez).
- **Interaktif menu test kapsami** — `parseMenuAnswer()` `selectHarnessInteractive()`'den saf fonksiyon olarak ayrildi ve export edildi. 9 offline test: sayi / id / Enter / gecersiz / sinir disi / negatif / bilinmeyen-id.

### Duzeltildi — Dusuk

- **Cursor rule header** — gereksiz `globs: **/*` satiri kaldirildi (`alwaysApply: true` varken anlamsiz).
- **`setPreference` dogrulamasi** — `defaultHarness` degerleri diske yazilmadan once harness registry'sine karsi dogrulaniyor.
- **Case-insensitive `--harness`** — `badi init --harness CURSOR` / `Gemini` / `ALL` artik dogru cozuluyor.
- **Kirilgan test assertion'lari** — `>10` / `>30` gibi sabit esikler gercek kaynak sayilariyla degistirildi (`readdirSync(SRC/commands).length`, `pass + warn + fail === checks.length`).
- **Cursor dizin sayimi** — `.cursor/` icin cift `result.created++` kaldirildi; install ozeti gercek dosya/dizin olusum sayilarini yansitiyor.

### Teknik
- `lib/preferences.js` — env-var destegi + `VALIDATORS` registry'si.
- `lib/commands/init.js` — `parseMenuAnswer` export edildi; `selectHarnessInteractive` artik parsing'i delege ediyor; non-TTY dali `saveDefault`'u kapatiyor.
- `lib/harnesses/cursor.js` — `transformCommand()` export; rule header kisaldi; `.cursor/` olusum sayimi duzeltildi.
- `lib/harnesses/index.js` — `resolveHarnesses` lookup'tan once inputu lowercase yapiyor.
- `tests/harness.test.js` — 15 yeni test (case-insensitive resolve, preface idempotency, rule header sekli, `parseMenuAnswer` 9 durum, env-var izolasyonu 2 durum). Toplam: 266/266 yesil.

## [1.12.0] - 2026-04-24

### Eklenen — Multi-harness destegi (issue #54)

Badi artik birden fazla LLM CLI'si ile calisabilir. `badi init` ile Claude Code, Cursor veya Gemini CLI icin dosyalar uretilebilir.

- **Interaktif secim menusu** — `badi init` argumansiz calistirinca harness secim menusu gosterir.
- **`--harness <id>`** — non-interactive kurulum: `claude`, `cursor`, `gemini`, `all`, veya virgul-ayrimli (`claude,cursor`).
- **Harness-aware update/doctor** — `badi update` ve `badi doctor` kurulu harness'i otomatik tespit edip hedef alir.
- **Preferences** — `~/.config/badi/preferences.json` icinde `defaultHarness` (bir sonraki `badi init` varsayilan olarak onu onerir). `--no-save` ile opt-out.

### Harness matrisi

| Harness | Kurallar | Komutlar | MCP | Subagents | Hooks | Skills |
|---------|:--------:|:--------:|:---:|:---------:|:-----:|:------:|
| Claude Code | `CLAUDE.md` | 77 | `.mcp.json` | 21 | 12 | 23 |
| Cursor | `.cursor/rules/badi-main.mdc` | 77 | `.cursor/mcp.json` | — | — | — |
| Gemini CLI | `GEMINI.md` (birlesik) | inline | `.gemini/settings.json` | — | — | — |

Cursor'da 12 hook + 23 skill, Gemini'de ek olarak 21 subagent + 77 slash komut desteklenmiyor — `badi init` ciktisinda `skippedComponents` raporunda gorunur.

### Teknik
- Yeni `lib/harnesses/` dizini: `claude.js`, `cursor.js`, `gemini.js`, `index.js` (registry + `resolveHarnesses` + `detectHarness`).
- Yeni `lib/preferences.js` — `~/.config/badi/preferences.json` read/write.
- `lib/commands/init.js`, `update.js`, `doctor.js` — adapter registry uzerinden dispatch edecek sekilde refactor. Baska harness yoksa Claude-only davranis korunuyor.
- `tests/harness.test.js` icinde 44 yeni test (7 suite: registry, 3 adapter, init/update/doctor CLI akislari). Toplam suite: 251/251 yesil.

## [1.11.0] - 2026-04-22

### Eklenen — Icerik Turleri
- **`badi icerik newsletter [konu]`** — haftalik e-posta bulteni sablonu (A/B konu satiri, on izleme, hook, CTA, footer, HTML config).
- **`badi icerik podcast [konu]`** — episode notu + show notes iskelesi (hook, dakika bazli akis, transkript iskelesi, platform metadata, sosyal klip onerileri).
- **`badi icerik thread [konu]`** — 10-postluk X/LinkedIn thread (hook → problem → hikaye → 3 anahtar nokta → karsi arguman → ders → uygulama → CTA + engagement stratejisi).
- **`badi icerik case-study [konu]`** — musteri basari hikayesi: one-liner, manset metrik, problem/cozum/sonuc tablosu, testimonial, dagitim plani.
- Dort tur de `--lang tr,en` ile TR+EN destekliyor.

### Eklenen — ASO Genislemeleri
- **`badi aso playstore <app-id>`** — mevcut `lookupPlayStore` scraper'i ile Google Play audit.
- **`badi aso reviews <app-id>`** — iTunes RSS'den gercek yorumlari ceker, anahtar kelime tabanli sentiment siniflandirma (pozitif / negatif / bug / feature_request / notr) yapar, en kritik 5 + en cok istenen 5 ozelligi listeler.
- **`badi aso screenshots <app-id>`** — uygulamaya ozel varlik dokumunu: yonelim dagilimi, cozunurluk dagilimi, ornek URL'ler, oneriler. Eski `badi aso screenshots` (id'siz) genel boyut rehberi olarak kaliyor.

### Eklenen — SEO Genislemeleri
- **`badi seo backlinks <domain>`** — en iyi cabali ucretsiz yaklasim. DuckDuckGo mention araması (site-disla filtresi) + Wayback Machine CDX snapshot varligi birlesimi. Tam backlink profili degil, yonsel veri oldugu net belirtilir.
- **`badi seo rank <domain> <anahtar-kelime>`** — DuckDuckGo organik rank kontrolu (ilk ~30 sonuc), domain bulununca pozisyonu isaretler.
- **`badi seo compare <url1> <url2>`** — yan yana SEO audit karsilastirmasi: HTTPS, title/meta uzunluklari, OG taglar, canonical, baslik yapisi, gorsel alt kapsami, kelime sayisi, schema, HTML boyutu, script sayisi, compression.

### Eklenen — Mobile Genislemeleri
- **`badi mobile crash-setup <fw> <provider>`** — React Native, Flutter, iOS ve Android icin Sentry veya Crashlytics kurulum iskelesi, yapistir-calistir config snippet'leriyle.
- **`badi mobile deeplink [domain|scheme://]`** — URL scheme'leri (RFC 3986) dogrular, `apple-app-site-association` + `assetlinks.json` dosyalarini ceker, appID, package name, SHA256 fingerprint on-eki ve test URL komutlarini raporlar.
- **`badi mobile ota [codepush|expo]`** — App Center CodePush (emeklilik uyarisi ile) ve Expo EAS Update icin adim adim OTA kurulum (configure → release → rollback).

### Eklenen — Publish Orkestratoru
- **`badi publish`** — tek komutla tum surum akisini calistirir: temiz git kontrolu → branch dogrulama → CHANGELOG kapisi → `package.json` version bump (varsa `package-lock.json` dahil) → commit → tag → main + tag push → `gh release create --generate-notes` → `npm publish --access public`.
- Bayraklar: `--version patch|minor|major`, `--dry-run`, `--skip-npm`, `--skip-github`, `--skip-changelog`, `-m/--message`.
- **`badi publish check`** — on-kontrol: git temizligi, branch, paket metadata, CHANGELOG, `gh` CLI, `npm whoami`.

### Teknik
- `lib/templates/tr.js` + `lib/templates/en.js` — her iki dilde 4 yeni template fonksiyonu (newsletter, podcast, thread, caseStudy).
- `lib/aso-helpers.js` — yeni export'lar: `fetchAppStoreReviews`, `analyzeSentiment`, `parseScreenshotUrl`.
- `lib/commands/seo.js` — DuckDuckGo artik POST + browser UA ile cagriliyor (GET shell sayfasi donduruyordu).
- `lib/commands/publish.js` — yeni ~330 satirlik orkestratör modul.
- icerik, aso, seo, mobile, publish test dosyalarina 27 yeni test eklendi (toplam 202/202 yesil).
- Yeni calisma-zamani bagimliligi yok.

## [1.10.0] - 2026-04-22

### Eklenen — Frontend Taste (Premium UI Skill'leri)
- **9 yerlesik tasarim varyanti** `.claude/skills/frontend-taste/` altinda — Claude Code'un jenerik "AI gibi goruken" UI uretmesini engeller:
  - `default` (design-taste-frontend) — genel amacli; DESIGN_VARIANCE / MOTION_INTENSITY / VISUAL_DENSITY kadranlari
  - `gpt-taste` — sert editoryal, AIDA yapisi, zorunlu GSAP ScrollTriggers
  - `minimalist` (minimalist-ui) — Notion / Linear editoryal hissi
  - `brutalist` (industrial-brutalist-ui) — Isvicre tipografisi + ham grid
  - `soft` (high-end-visual-design) — ustun ajans hissi, spring motion
  - `redesign` (redesign-existing-projects) — mevcut UI'i denetle + duzelt
  - `output` (full-output-enforcement) — anti-truncation, diger varyantlarla istiflenir
  - `stitch` (stitch-design-taste) — Google Stitch icin `DESIGN.md` ureticisi
  - `images-first` (image-taste-frontend) — referans gorselli workflow
- **`badi taste` CLI** — varyantlari listele, incele, prompt al, durum kontrolu
  - `badi taste` — 9 varyanti acikamalariyla listele
  - `badi taste show <id>` — bir varyantin tam SKILL.md'sini yazdir
  - `badi taste prompt <id>` — Claude Code icin tetikleme ornegi goster
  - `badi taste status` — 9/9 varyantin kurulu oldugunu dogrula
- Claude Code'ta prompt icinde varyant adini gecirerek tetiklenir (ornek: "frontend-taste/brutalist skill'i kullan.")

### Teknik
- `lib/commands/taste.js` — yeni komut modulu (~170 satir)
- `bin/badi.js` — yardim ve komut haritasi guncellendi
- Yeni bagimlilik yok; skill'ler mevcut `badi init` / `badi update` akisiyla kopyalanir
- `package.json` version: 1.10.0

## [1.9.0] - 2026-04-21

### Eklenen — Global Dokumantasyon + Yerlesik Skill
- **Ingilizce dokumantasyon birincil olarak**: `README.md` ve `CHANGELOG.md` artik Ingilizce (npm global kesfi icin)
- **Turkce dokumantasyon korundu**: `README.tr.md` ve `CHANGELOG.tr.md` — dil secici linkli
- **Mobile App Store Screenshots Skill**: `.claude/skills/mobile/app-store-screenshots/` yerlesik skill
  - Claude Code'a "App Store screenshot olustur" dediginde otomatik tetiklenir
  - Next.js iskelesi + html-to-image ile tum Apple/Google cozunurluklerinde export
  - `badi init` ile otomatik kurulur (ek komut gerekmez)
- `badi mobile assets screenshots` cikisi skill'i referansliyor

### Teknik
- Yeni dosyalar: `README.tr.md`, `CHANGELOG.tr.md` `files` listesinde
- `package.json` version: 1.9.0
- CLI hala TR (backward compatible) — full i18n v1.10.0 roadmap'inde

## [1.8.2] - 2026-04-19

### Eklenen
- **`badi update --force`** — Slash/ajan/hook dosyalarini ZORLA guncelle (eski surumden kalan iceriklerin uzerine yazar)
- User dosyalari korunur: memory.md, knowledge-base.md, workspace/, plugins/, logs/, backups/
- Guncelleme ozet mesaji netlesti — ustune yazilan vs korunan dosyalar ayri gosteriliyor
- Yeni dosya eklenmediyse kullanici `--force` onerisi goruyor

### Onceki davranis
`badi update` sadece YENI dosyalari ekliyordu, mevcut slash/ajan icerigini guncellemiyordu.
Artik `--force` ile tam guncelleme mumkun (kullanici ozellestirmeleri sadece memory/workspace gibi alanlarda korunur).

### Kullanim
```bash
badi update              # Guvenli — sadece eksikler
badi update --force      # Tam — tum icerik guncellenir (memory/workspace haric)
badi update --dry-run    # On izleme
```

## [1.8.1] - 2026-04-19

### Iyilestirilen
- `badi doctor` sorun tespitinde daha rehberli cozum onerileri gosteriyor
- README'ye "Sorun Giderme" bolumu eklendi — yaygin hata mesajlari + cozumleri
- Hook eksik hatasi (`guard-bash.sh: No such file or directory`) icin acik rehberlik

## [1.8.0] - 2026-04-19

### Eklenen — AI/LLM + DevOps

**badi ai (5 alt komut):**
- `ai token` — .claude/ token kullanim analizi (kategori bazli + en buyuk dosyalar)
- `ai prompt-test` — Slash/ajan dosyalari regression test
- `ai memory-diff` — memory.md + knowledge-base limit kontrol
- `ai review` — Staged diff Claude API ile kod review (Haiku 4.5)
- `ai translate [file] --to [lang]` — Markdown cevirisi

**badi dev (5 alt komut):**
- `dev deps` — Bagimlilik guncelleme analizi (patch/minor/major)
- `dev deps --apply-patch` — Otomatik patch guncelleme
- `dev bundle` — Bundle size + framework tespit + en buyuk assetler
- `dev docker-lint` — Dockerfile best practice (FROM/USER/HEALTHCHECK vs)
- `dev env-check` — .env dosyasi dogrulama (eksik/fazla/placeholder)
- `dev api-test [url]` — HTTP endpoint tester (method/body/header/expect)

**Slash komutlari (10 yeni):**
- `/ai-token`, `/ai-review`, `/ai-translate`, `/prompt-test`, `/memory-diff`
- `/deps-update`, `/bundle-analyze`, `/docker-lint`, `/env-check`, `/api-test`

### Teknik
- `lib/commands/ai.js` — Claude API entegrasyonu (ANTHROPIC_API_KEY)
- `lib/commands/dev.js` — npm/yarn/pnpm detect + native tooling
- 11 yeni test (toplam 169)
- Toplam **76 slash komut** (66 + 10)

## [1.7.0] - 2026-04-19

### Eklenen — Eksik Slash Komutlari
CLI komutu var ama slash yoktu — 9 yeni `.claude/commands/`:
- `/wp` — WordPress site yonetimi (v1.4+)
- `/seo` — SEO denetim (v1.4+)
- `/aso` — App Store Optimization (v1.5+)
- `/mobile` — Mobil proje yonetim (v1.5+)
- `/stats` — Kullanim analitikleri (v1.1+)
- `/schedule` — Zamanlanmis hatirlaticilar (v1.2+)
- `/icerik-ara` — Arsiv arama (v1.2+)
- `/icerik-sablon` — Sablon mirasi (v1.2+)
- `/icerik-perf` — Icerik performans (v1.1+)

### Degisen — Mevcut Slash Komut Entegrasyonlari
Mevcut komutlara v1.6 CLI arac entegrasyonu eklendi:
- `/health` — `badi secret-scan`, `ssl`, `dns`, `lighthouse`, `a11y`
- `/security-scan` — `badi secret-scan` on calistirma
- `/audit` — T4 seviyesinde Badi CLI suite
- `/deploy` — Pre-deploy `secret-scan --git` (kritik ise engelle)
- `/perf-check` — `badi lighthouse` production metric
- `/changelog` — `badi changelog --write` hizli uretim
- `/release` — 4 komutluk workflow (scan/changelog/check/release)

### Sonuc
- **66 slash komutu** (57 + 9)
- **21 CLI komutu** (hepsinin slash karsiligi var)
- **12 hook** (tumu aktif)
- Katmanli mimari: CLI -> Slash -> Ajan

## [1.6.0] - 2026-04-19

### Eklenen — Domain Saglik + Guvenlik + Git Workflow

- **badi ssl [domain]** — SSL sertifika analizi (expire, TLS surumu, cipher gucu)
- **badi dns [domain]** — DNS kayit denetimi (A/AAAA/MX/TXT/SPF/DMARC/CAA) + email guvenlik skoru
- **badi whois [domain]** — Domain tescil + expire + transfer lock
- **badi lighthouse [url]** — PageSpeed Insights uzerinden Core Web Vitals + Perf/A11y/SEO/BP
- **badi secret-scan** — 17 pattern (AWS/GCP/GitHub/OpenAI/Stripe/npm/DB URI/private keys), `--git` ile history tarama
- **badi a11y [url]** — WCAG 2.1 accessibility audit (axe-core)
- **badi commit** — Conventional commit yardimi + format dogrulama (`--check`, `--message`)
- **badi changelog** — Git log'dan gruplu CHANGELOG.md uretimi (`--from`, `--to`, `--version`, `--write`)

### Eklenen — Slash Komutlar (.claude/commands/)
- `/ssl-check` — Badi CLI + yorumlama rehberi
- `/dns-audit` — DNS + email guvenlik analizi
- `/whois` — Domain saglik
- `/lighthouse` — Performance/A11y/SEO audit
- `/secret-scan` — Sir tarama + aksiyon plani
- `/a11y-audit` — WCAG uyum + manuel test hatirlatmasi
- `/conv-commit` — Staged change analiz + commit
- `/changelog-gen` — Release workflow

### Teknik
- `lib/commands/domain.js` — SSL (TLS socket), DNS (node:dns), WHOIS (TCP socket)
- `lib/commands/lighthouse.js` — PSI API entegrasyonu
- `lib/commands/secret-scan.js` — 17 regex pattern, false-positive filter
- `lib/commands/a11y.js` — PSI accessibility kategorisi
- `lib/commands/commit.js` — Conventional format regex, git log parse
- 15 yeni test (toplam 158)

## [1.5.0] - 2026-04-18

### Eklenen — Mobil ve ASO

- **badi aso** — App Store Optimization komut seti (closes #47)
  - `audit` — iOS app listing denetimi, skor hesaplama
  - `keywords` — Title/subtitle/description keyword analizi
  - `metadata` — iOS/Android karakter limit rehberi
  - `review` — Review response sablonlari
  - `compete` — Iki app karsilastirma + ortak/farkli keywordler
  - `screenshots` — iOS/Android boyut rehberi
  - `search` — iTunes API ile app arama
- **badi mobile** — Mobil proje yasam dongusu (closes #49, #50, #51)
  - `init` — React Native, Flutter, Expo, Swift, Kotlin template
  - `version bump` — iOS/Android/Flutter version sync (package.json + Info.plist + build.gradle + pubspec.yaml)
  - `build` — iOS/Android release build (RN + Flutter)
  - `release` — TestFlight, Play Internal, App Store, Play rehberleri
  - `assets icon/splash/screenshots` — Boyut ve tasarim rehberleri
- **badi icerik release-notes** — App Store/Play Store release notes (closes #48)
  - `--platform ios|android` — 4000/500 karakter limit
  - `--lang tr,en` — Paralel uretim
- **badi icerik post --platform** — Mobil platform variantlari (closes #53)
  - `appstore`, `playstore`, `mobile` CTA bloklari

### Teknik
- `lib/aso-helpers.js` — iTunes Lookup/Search + Play Store scrape
- `lib/commands/aso.js` — 7 alt komut
- `lib/commands/mobile.js` — 5 alt komut grubu
- 28 yeni test (toplam 143)

## [1.4.3] - 2026-04-18

### Degisen
- Harici repo referanslari temizlendi (52 dosya)
- README, SECURITY, CHANGELOG'da harici linkler kaldirildi
- `.claude/skills/security-check/` altindaki 49 SKILL.md dosyasinda metadata sadelestirildi
- Badi odakli metadata (author, homepage, organization alanlari kaldirildi)

## [1.4.2] - 2026-04-17

### Performans
- **Startup suresi %96 azaldi** (813ms → 26ms) — lazy command loading
- `bin/badi.js` artik komutlari dinamik import ediyor — sadece calisan komut yukleniyor
- Template lazy loading: TR/EN sablonlar (~800 satir) sadece sablon uretiminde yukleniyor
- `levenshteinDistance` O(m\*n) bellek → O(n) bellek (tek satir DP)
- Erken cikis optimizasyonu (boy farki kontrolu)

### Olcumler
| Komut | Once | Sonra | Iyilesme |
|-------|------|-------|----------|
| `badi --version` | 813ms | 26ms | %97 |
| `badi list --agents` | ~800ms | 29ms | %96 |

## [1.4.1] - 2026-04-17

### Duzeltilen
- **Guvenlik**: SEO komutlarinda SSRF korumasi eklendi (localhost, private IP, non-http engellendi)
- **Guvenlik**: WordPress `appPassword` base64 obfuscate + `wp-sites.json` dosyasina 0600 mode
- **Bug**: `seo sitemap` operator precedence hatasi (404'te bile sitemap bulundu sanirdi)
- `wp update` komutlarinda timeout 120s'ye uzatildi (buyuk sitelerde yetersiz kaliyordu)
- WP test cleanup iyilestirmesi

## [1.4.0] - 2026-04-17

### Eklenen
- **badi wp** — WordPress site yonetimi (dijital ajans ozelligi)
  - `wp add/list/remove` — site konfigurasyonu (WP-CLI veya REST API)
  - `wp status` — WP surumu, aktif tema, eklenti durumu
  - `wp plugins/themes` — detayli eklenti ve tema listesi
  - `wp update` — core/plugins/themes toplu guncelleme
  - `wp security` — 6 nokta guvenlik taramasi
- **badi seo** — SEO denetim ve analiz
  - `seo audit` — 20+ kontrol noktasi, skor hesaplama
  - `seo meta` — meta tag analizi ve eksik tag tespiti
  - `seo sitemap` — robots.txt + sitemap.xml dogrulama
  - `seo speed` — TTFB, HTML boyutu, kaynak analizi, compression
- 10 yeni test (toplam 115)

### Duzeltilen
- CI test script uyumluluk (tests/ → tests/*.test.js)

## [1.3.2] - 2026-04-16

### Duzeltilen
- **KRITIK**: Command injection — execSync yerine execFileSync (plugin.js)
- **KRITIK**: guard-bash.sh pipe zincirleme hatasi (proje disi yazma tespiti calismiyordu)
- VERSION artik package.json'dan okunuyor (tek kaynak, senkron hatasi onlendi)
- Habit streak hesaplama mantik hatasi (stats.js)
- CSV export formula injection korunmasi (stats.js)
- Schedule wrap-around gun araligi (sat-sun, fri-mon artik calisiyor)
- Chalk fallback Proxy tabanli (tum zincir kombinasyonlari destekleniyor)
- perf add atomik append (race condition onlendi)
- session-reset.sh macOS uyumsuz -printf kaldirildi
- dependency-audit.sh cross-platform date + pnpm destegi eklendi
- `badi list` artik kullanicinin projesini listeliyor (PKG_ROOT degil)
- `badi update` CLAUDE.md eksikse ekliyor
- `badi icerik ac --open` ile editor'de dosya aciyor
- checkDuplicates uyari kodu exit(2) (hata degil uyari)
- Unused imports temizlendi (helpers.js)
- Schedule parseTimeSpec gecersiz saat validasyonu (0-23:0-59)

### Eklenen
- GitHub Actions CI workflow (Node 18/20/22 x ubuntu/macos)
- GitHub Actions publish workflow (npm provenance)
- Dependabot haftalik npm + actions guncelleme
- FUNDING.yml (GitHub Sponsors + Buy Me a Coffee)
- npm downloads + CI status badge README'de
- v1.0.0, v1.1.0, v1.2.0, v1.3.0 GitHub Releases

## [1.3.1] - 2026-04-13

### Eklenen
- 48 guvenlik skill entegrasyonu
- OWASP Top 10 tam kapsam: SQLi, XSS, CSRF, SSRF, RCE, XXE ve daha fazlasi
- 7 dil bazli guvenlik tarayicisi: Go, TypeScript, Python, PHP, Rust, Java, C#
- 3000+ guvenlik kontrol maddesi
- 4-fazli guvenlik pipeline: Kesfet → Tara → Dogrula → Raporla
- Confidence scoring ile false positive azaltma

## [1.3.0] - 2026-04-12

### Degisen
- bin/badi.js 3812 satirdan 135 satira dusuruldu (15 ESM modul)
- CLAUDE.md 6.8KB'dan 1.2KB'a sadelelestirildi (%82 azalma)
- Skills 676KB'dan 256KB'a optimize edildi (%62 azalma)
- Commands 264KB'dan 236KB'a optimize edildi
- track-usage.sh matcher daraltildi (tum araclar → Bash|Write|Edit)
- dependency-audit.sh'e 24 saat cache eklendi
- Hook'lara akilli filtreleme eklendi (test/tmp dosyalari atlanir)
- Log dosyalarina rotasyon eklendi (usage 1000, incident/failure 500 satir)

## [1.2.0] - 2026-04-12

### Eklenen
- `badi icerik ara` — arsiv arama + benzerlik tespiti + --force
- `--lang tr,en` — coklu dil icerik uretimi (TR/EN paralel)
- `badi icerik sablon` — sablon mirasi sistemi (olustur/list/sil + --sablon)
- `badi schedule` — zamanlanmis hatirlaticilar (add/list/remove/check)
- EN sablonlar: 6 icerik turu icin Ingilizce versiyonlar
- Levenshtein + Jaccard benzerlik algoritmalari
- Frontmatter parse destegi
- preferences.json ile varsayilan dil ayari
- 33 yeni test (toplam 105)

## [1.1.0] - 2026-04-12

### Eklenen
- `badi stats` — kullanim istatistikleri (bar chart, trend, habit streak, CSV export)
- `badi completion bash|zsh|fish` — kabuk tamamlama scripti uretimi
- `badi icerik perf` — icerik performans takibi (add/list/trend/roi/platform)
- Update notifier — npm registry kontrolu, 24 saat cache
- track-usage.sh hook — PostToolUse ile kullanim loglama
- 24 yeni test (toplam 72)

## [1.0.0] - 2026-04-09

### Eklenen
- 21 uzman ajan (guvenlik, performans, test, API, mimari, icerik, proje planlama)
- 50 is akisi komutu (oturum, kalite, dagitim, strateji, icerik)
- 12 guvenlik hook'u (guard-bash, branch-guard, backup, completeness-gate)
- 21 beceri kategorisi (1000+ prosedur)
- CLI: init, update, doctor, list, plugin alt komutlari
- Icerik uretim motoru: post, karousel, video, gorsel, takvim, marka
- Plugin sistemi
- 6 katmanli bellek mimarisi
- 48 test
