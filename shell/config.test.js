// The box's own record that onboarding is finished.
//
// The launcher keeps a copy in its localStorage for a synchronous first render, but
// that store is not always the truth: an Electron instance that lost Chromium's
// storage lock reads it EMPTY, and a fully configured box was then walked through
// setup again - and could not save the answer either, so it asked at every start.
// This is the copy that survives that, so it has to be on disk, not in memory.
const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tvbox-config-test-"));
const REAL_HOME = process.env.HOME;
process.env.HOME = HOME;
const config = require("./config"); // resolves ~/.tvbox/config.json at import
const FILE = path.join(HOME, ".tvbox", "config.json");

test("a box that was never set up says so", () => {
  assert.strictEqual(config.publicConfig().setup.done, false);
});

test("recording it lands on disk, not just in memory", () => {
  assert.strictEqual(config.setSetupDone(), true);
  assert.strictEqual(config.publicConfig().setup.done, true);
  const onDisk = JSON.parse(fs.readFileSync(FILE, "utf8"));
  assert.strictEqual(onDisk.setup.done, true);
  assert.ok(typeof onDisk.setup.at === "number", "when, for anyone debugging later");
});

test("re-confirming it keeps when onboarding actually finished", () => {
  // The launcher re-confirms this on any start where its own copy went missing, so
  // the timestamp has to survive that - otherwise it drifts to "last seen" and
  // stops answering the only question it is there for.
  config.setSetupDone(); // stand on our own feet, not on the previous test's write
  const first = JSON.parse(fs.readFileSync(FILE, "utf8")).setup.at;
  config.setSetupDone();
  config.setSetupDone();
  assert.strictEqual(JSON.parse(fs.readFileSync(FILE, "utf8")).setup.at, first);
});

test("it is the launcher's only secret-free view of it", () => {
  // publicConfig is everything the launcher may see; the flag has to be in there or
  // the launcher has nothing to fall back on when its own store reads empty.
  assert.ok("setup" in config.publicConfig());
});

test("nothing else in the config is disturbed by recording it", () => {
  config.setAppConfig("plex", { baseUrl: "http://plex.example" });
  config.setSetupDone();
  assert.deepStrictEqual(config.appConfig("plex"), { baseUrl: "http://plex.example" });
  assert.strictEqual(config.publicConfig().setup.done, true);
});

// The ERTM toggle is a GLOBAL Bluetooth change reached over the HTTP config API,
// and the root applier greps config.json for a literal JSON true/false - so the
// only safe thing to store is a real boolean, and what the launcher is shown has
// to agree with what the applier will do.
test("the ERTM toggle stores a real boolean and ignores anything else", () => {
  assert.strictEqual(config.publicConfig().bluetooth.disableErtm, false, "defaults off");

  config.setBluetooth({ disableErtm: true });
  assert.strictEqual(config.publicConfig().bluetooth.disableErtm, true);
  config.setBluetooth({ disableErtm: false });
  assert.strictEqual(config.publicConfig().bluetooth.disableErtm, false);

  // A truthy non-boolean must not enable it: "false" is exactly what a hand-rolled
  // curl sends, and coercion would turn it on.
  for (const junk of ["false", "true", 1, 0, "", null, {}, []]) {
    config.setBluetooth({ disableErtm: junk });
    assert.strictEqual(config.publicConfig().bluetooth.disableErtm, false, `junk ${JSON.stringify(junk)} stayed off`);
  }

  // Junk already ON disk reads as off too - the applier would leave the radio alone,
  // so the row must not claim otherwise.
  config.setBluetooth({ disableErtm: true });
  const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
  raw.bluetooth.disableErtm = "false";
  fs.writeFileSync(FILE, JSON.stringify(raw));
  assert.strictEqual(config.publicConfig().bluetooth.disableErtm, false);
});

// An app's manifest-declared switches. The app id and the key are both object keys
// here and both come from a manifest, so the guards are the subject.
test("an app switch is stored under its app id, and reads back", () => {
  assert.strictEqual(config.setAppSwitch("youtube", "cast", false), true);
  assert.strictEqual(config.appSwitches("youtube").cast, false);
  assert.strictEqual(config.setAppSwitch("youtube", "cast", true), true);
  assert.strictEqual(config.appSwitches("youtube").cast, true);
  // Sections keyed by app id, never a section NAMED after the app: an app id is not
  // a namespace we control, so `update` must not be able to reach the shell's own.
  assert.strictEqual(config.setAppSwitch("update", "auto", false), true);
  assert.strictEqual(config.appSwitches("update").auto, false);
  assert.notStrictEqual(config.publicConfig().update.auto, false, "the shell's own update setting is untouched");
});

test("a switch key or app id that is not a property is refused", () => {
  for (const id of ["__proto__", "constructor", "prototype", "With Caps", "a".repeat(65), ""]) {
    assert.strictEqual(config.setAppSwitch(id, "cast", true), false, "id " + JSON.stringify(id));
  }
  for (const key of ["__proto__", "constructor", "prototype", "Cast", "with space", "k".repeat(33), ""]) {
    assert.strictEqual(config.setAppSwitch("youtube", key, true), false, "key " + JSON.stringify(key));
  }
  assert.deepStrictEqual(Object.keys(config.appSwitches("youtube")), ["cast"], "and nothing else was written");
  assert.strictEqual({}.cast, undefined, "Object.prototype is unpolluted");
});

test("the value is a boolean whatever was passed, and an unknown app reads empty", () => {
  config.setAppSwitch("someapp", "flag", "yes");
  assert.strictEqual(config.appSwitches("someapp").flag, true);
  assert.deepStrictEqual(config.appSwitches("nosuchapp"), {});
  // A lookup for a name every object has must not answer with a function.
  assert.deepStrictEqual(config.appSwitches("constructor"), {});
});

test("both caps hold, and a switch already stored stays flippable at the cap", () => {
  for (let i = 0; i < 8; i++) assert.strictEqual(config.setAppSwitch("capped", "k" + i, true), true);
  assert.strictEqual(config.setAppSwitch("capped", "k8", true), false, "the 9th switch of one app");
  assert.strictEqual(config.setAppSwitch("capped", "k0", false), true, "an existing one still moves");
  assert.strictEqual(config.appSwitches("capped").k0, false);
});

test("a corrupted appSwitches section degrades to empty rather than throwing", () => {
  const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
  raw.appSwitches = "not an object";
  fs.writeFileSync(FILE, JSON.stringify(raw));
  assert.deepStrictEqual(config.appSwitches("youtube"), {});
  assert.strictEqual(config.setAppSwitch("youtube", "cast", true), true, "and a write repairs it");
  assert.strictEqual(config.appSwitches("youtube").cast, true);
});

test.after(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  if (REAL_HOME === undefined) delete process.env.HOME;
  else process.env.HOME = REAL_HOME;
});

// ---- the firetv IR backend ---------------------------------------------------------
// A third blaster whose "device" is the Fire TV remote already paired to the box. It
// carries no secret - the BlueZ bond is the credential - so the block is a MAC plus
// which plan entry each action points at.
test("a firetv blaster round-trips, and only with a real MAC", () => {
  config.setIr({
    backend: "firetv",
    firetv: { mac: "7c:ed:c6:12:e6:3c", actions: { input_hdmi2: "tv:HDMI2", soundbar_power: "audio:Power" } },
  });
  const pub = config.publicConfig().ir;
  assert.equal(pub.backend, "firetv");
  assert.equal(pub.firetv.mac, "7C:ED:C6:12:E6:3C", "stored uppercase, however it was typed");
  assert.deepEqual(pub.firetv.actions, { input_hdmi2: "tv:HDMI2", soundbar_power: "audio:Power" });
  assert.equal(pub.configured, true);

  const raw = config.rawIr();
  assert.equal(raw.backend, "firetv");
  assert.equal(raw.firetv.mac, "7C:ED:C6:12:E6:3C");

  // A typo does NOT throw the action map away. This config is hand-edited, and losing a
  // whole mapping over one bad field is the kind of silence nobody notices until a
  // button stops working; an EMPTY mac is the deliberate way to clear it.
  config.setIr({ firetv: { mac: "not-a-mac", actions: { input_hdmi2: "tv:HDMI2" } } });
  assert.equal(config.publicConfig().ir.firetv.mac, "7C:ED:C6:12:E6:3C", "the stored MAC survives a typo");
  assert.deepEqual(config.publicConfig().ir.firetv.actions, {
    input_hdmi2: "tv:HDMI2",
    soundbar_power: "audio:Power",
  });

  config.setIr({ firetv: { mac: "" } });
  assert.equal(config.publicConfig().ir.firetv.mac, "", "an empty MAC clears the block");
});

test("an action pointing nowhere real is dropped, not stored", () => {
  // The value becomes a lookup into the saved remote plan. A malformed one would fail
  // per-press with nothing on any screen having said so, which is the failure this
  // whole area keeps producing - so it is refused at the save.
  config.setIr({
    backend: "firetv",
    firetv: {
      mac: "7C:ED:C6:12:E6:3C",
      actions: {
        input_hdmi2: "tv:HDMI2", // good
        input_hdmi3: "tv:hdmi3", // wrong case - not a key name
        soundbar_power: "speaker:Power", // not a device kind
        soundbar_mute: "audio:Volume", // not a key
        mute: "audio:Mute; rm -rf /", // not a target at all
      },
    },
  });
  assert.deepEqual(config.publicConfig().ir.firetv.actions, { input_hdmi2: "tv:HDMI2" });
});

test("every action in the vocabulary can be mapped", () => {
  // The list is closed, and a name that silently would not store is a feature that
  // looks configured and never fires.
  const actions = {};
  for (const a of [
    "volume_up",
    "volume_down",
    "mute",
    "tv_power",
    "input_hdmi1",
    "input_hdmi2",
    "input_hdmi3",
    "input_hdmi4",
    "soundbar_power",
    "soundbar_volume_up",
    "soundbar_volume_down",
    "soundbar_mute",
  ])
    actions[a] = "tv:Power";
  config.setIr({ backend: "firetv", firetv: { mac: "7C:ED:C6:12:E6:3C", actions } });
  assert.deepEqual(Object.keys(config.publicConfig().ir.firetv.actions).sort(), Object.keys(actions).sort());
});

test("a button can be bound to an IR action", () => {
  // The remap is what puts a TV input on a button the remote has no key for. The NAME
  // is not checked against the blaster's mapping here on purpose: the two are edited on
  // different screens, and dropping the binding would lose it silently.
  config.setRemote({
    devices: {
      "7C:ED:C6:12:E6:3C": { name: "Remote Pro", keymap: { "ir:soundbar_power": [640], "ir:nope!": [641] } },
    },
  });
  const km = config.publicConfig().remote.devices["7C:ED:C6:12:E6:3C"].keymap;
  assert.deepEqual(km["ir:soundbar_power"], [640], "the headphone button's usage, 0x0280");
  assert.ok(!("ir:nope!" in km), "but the charset is still the charset");
});

test("a config.json that does not parse is kept aside, and a save does not erase it", () => {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, '{"mqtt":{"host":"broker","pass');
  assert.strictEqual(config.publicConfig().setup.done, false);
  const kept = fs.readdirSync(path.dirname(FILE)).filter((n) => n.startsWith("config.json.corrupt-"));
  assert.equal(kept.length, 1, "the unreadable file is set aside");
  config.setSetupDone();
  assert.equal(
    fs.readFileSync(path.join(path.dirname(FILE), kept[0]), "utf8"),
    '{"mqtt":{"host":"broker","pass',
    "the next save does not touch the only copy",
  );
});

test("a wrong PIN locks further checks after a few tries, and the right one clears it", () => {
  const lim = config._pinLimitForTest;
  let t = 1e12;
  lim.now = () => t;
  config.setParental({ pin: "4321" });
  for (let i = 0; i < 5; i++) assert.strictEqual(config.verifyPin("0000"), false);
  assert.ok(config.pinLockedFor() > 0, "locked after five misses");
  assert.strictEqual(config.verifyPin("4321"), false, "even the right PIN waits out the lock");
  t += 31 * 1000;
  assert.strictEqual(config.verifyPin("4321"), true);
  assert.strictEqual(config.pinLockedFor(), 0);
  assert.strictEqual(config.verifyPin("0000"), false);
  assert.strictEqual(config.pinLockedFor(), 0, "the count starts over after a success");
  config.setParental({ pin: "" });
  lim.now = () => Date.now();
});

test("an app's wrong PINs lock that app, not the owner's PIN pad", () => {
  config.setParental({ pin: "4321" });
  for (let i = 0; i < 5; i++) assert.strictEqual(config.verifyPin("0000", "app:x"), false);
  assert.ok(config.pinLockedFor("app:x") > 0);
  assert.strictEqual(config.pinLockedFor("launcher"), 0);
  assert.strictEqual(config.verifyPin("4321"), true, "the launcher is counted on its own");
  assert.strictEqual(config.verifyPin("4321", "app:x"), false, "the app waits out its own lock");
  config.setParental({ pin: "" });
  config._pinLimitForTest.by.clear();
});

// ---- caching, isolation, no-op skip, and atomic batching ---------------------------
test("warm reads hit the stat-validated cache, and external changes invalidate it immediately", () => {
  const fsutil = require("./fsutil");
  config.setUi({ hourFormat: "24", locale: "en" });
  config.setParental({ lockedGroups: ["adult"] });

  const realRead = fsutil.readJsonGuarded;
  let diskReads = 0;
  fsutil.readJsonGuarded = (...args) => {
    diskReads++;
    return realRead(...args);
  };
  try {
    // Repeated reads across getters must not re-open or re-parse config.json.
    for (let i = 0; i < 10; i++) {
      assert.strictEqual(config.publicConfig().ui.hourFormat, "24");
      assert.strictEqual(config.uiLocale(), "en");
      assert.deepStrictEqual(config.lockedGroups(), ["adult"]);
      assert.deepStrictEqual(config.rawPhoneRemote(), {});
    }
    assert.strictEqual(diskReads, 0, "warm reads must stay in memory");

    // External atomic rename (different inode) invalidates on the very next read.
    const next = JSON.parse(fs.readFileSync(FILE, "utf8"));
    next.ui.hourFormat = "12";
    next.ui.locale = "hu";
    fsutil.writeJsonAtomic(FILE, next, { mode: 0o600 });
    assert.strictEqual(config.publicConfig().ui.hourFormat, "12");
    assert.strictEqual(config.uiLocale(), "hu");
    assert.strictEqual(diskReads, 1, "one reload after external atomic replace");

    // External deletion resets to defaults cleanly without throwing.
    fs.unlinkSync(FILE);
    assert.strictEqual(config.publicConfig().ui.hourFormat, "auto");
    assert.strictEqual(config.uiLocale(), "");
  } finally {
    fsutil.readJsonGuarded = realRead;
  }
});

test("mutating objects returned by getters or setters cannot corrupt the cache", () => {
  config.setParental({ lockedGroups: ["adult"] });
  config.setAppConfig("plex", { baseUrl: "http://plex.local" });
  config.setAppSwitch("youtube", "cast", true);
  const pr = config.setPhoneRemote({ enabled: true, phones: [{ id: "p1", key: "k1" }] });
  pr.enabled = false;
  pr.phones.push({ id: "evil", key: "bad" });

  config.lockedGroups().push("injected");
  config.publicConfig().parental.lockedGroups.push("injected2");
  config.appConfig("plex").baseUrl = "http://evil.invalid";
  config.appSwitches("youtube").cast = false;
  config.rawPhoneRemote().enabled = false;

  assert.deepStrictEqual(config.lockedGroups(), ["adult"]);
  assert.deepStrictEqual(config.publicConfig().parental.lockedGroups, ["adult"]);
  assert.strictEqual(config.appConfig("plex").baseUrl, "http://plex.local");
  assert.strictEqual(config.appSwitches("youtube").cast, true);
  assert.strictEqual(config.rawPhoneRemote().enabled, true);
  assert.strictEqual(config.rawPhoneRemote().phones.length, 1);
});

test("saving an unchanged value skips rewriting and fsyncing disk", () => {
  const fsutil = require("./fsutil");
  config.setBluetooth({ disableErtm: false });
  config.setUi({ hourFormat: "24" });

  const realWrite = fsutil.writeFileAtomic;
  let writes = 0;
  fsutil.writeFileAtomic = (...args) => {
    writes++;
    return realWrite(...args);
  };
  try {
    config.setBluetooth({ disableErtm: false });
    config.setBluetooth({ disableErtm: "junk" });
    config.setUi({ hourFormat: "24" });
    assert.strictEqual(writes, 0, "no disk write when serialized config is unchanged");

    config.setUi({ hourFormat: "12" });
    assert.strictEqual(writes, 1, "an actual change writes once");
  } finally {
    fsutil.writeFileAtomic = realWrite;
  }
});

test("batch coalesces multi-section writes into one atomic write and rolls back on error", () => {
  const fsutil = require("./fsutil");
  config.setUi({ hourFormat: "auto", locale: "en" });

  const realWrite = fsutil.writeFileAtomic;
  let writes = 0;
  fsutil.writeFileAtomic = (...args) => {
    writes++;
    return realWrite(...args);
  };
  try {
    // 4 setters inside one batch -> read-your-own-writes inside, 1 atomic flush at exit.
    config.batch(() => {
      config.setUi({ hourFormat: "24", locale: "hu" });
      config.setPlayer({ audioLang: "hun", subLang: "eng" });
      config.setWifi({ country: "HU" });
      config.setApps({ background: false });
      assert.strictEqual(config.uiLocale(), "hu", "reads inside batch see uncommitted edits");
      assert.strictEqual(config.rawPlayer().audioLang, "hun");
      assert.strictEqual(writes, 0, "no flush before the batch finishes");
    });
    assert.strictEqual(writes, 1, "one atomic write for all four sections");
    const onDisk = JSON.parse(fs.readFileSync(FILE, "utf8"));
    assert.strictEqual(onDisk.ui.hourFormat, "24");
    assert.strictEqual(onDisk.player.audioLang, "hun");
    assert.strictEqual(onDisk.wifi.country, "HU");
    assert.strictEqual(onDisk.apps.background, false);

    // An exception mid-batch leaves both disk and memory untouched.
    assert.throws(() => {
      config.batch(() => {
        config.setUi({ hourFormat: "12" });
        throw new Error("boom");
      });
    }, /boom/);
    assert.strictEqual(writes, 1, "aborted batch does not write disk");
    assert.strictEqual(config.publicConfig().ui.hourFormat, "24", "aborted batch does not taint cache");

    // A caught error inside a nested batch rolls back only the inner draft.
    config.batch(() => {
      config.setPlayer({ subLang: "deu" });
      assert.throws(() => {
        config.batch(() => {
          config.setPlayer({ subLang: "fra" });
          throw new Error("inner");
        });
      }, /inner/);
      assert.strictEqual(config.rawPlayer().subLang, "deu");
    });
    assert.strictEqual(writes, 2);
    assert.strictEqual(config.rawPlayer().subLang, "deu");
  } finally {
    fsutil.writeFileAtomic = realWrite;
  }
});
