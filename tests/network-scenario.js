globalThis.vedrNetworkScenario = async function (scenario, { check, capture, welcome }) {
  const { localName, parent, privateUrl, blockedUrl, publicUrl, copyName, publicCopyName } = scenario;
  const item = (selector) => document.querySelector(selector);
  const pause = () => new Promise((resolve) => setTimeout(resolve, 40));
  const assert = (condition, label) => { if (!condition) throw Error(label); };
  const errorNote = () => item("#network-error:not([hidden])")?.textContent.trim();
  const status = () => item("#notice:not([hidden]) #app-status")?.textContent.trim();
  const wait = async (condition, label) => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (condition()) return;
      await pause();
    }
    throw Error([label, errorNote(), status()].filter(Boolean).join(" · "));
  };
  const enable = (selector) => item(selector + ":enabled");
  const dialogOpen = () => item("#network-dialog")?.open;
  const graphHas = (message) => [...document.querySelectorAll("[data-commit]")]
    .some((row) => row.textContent.includes(message));
  const setField = (selector, value, event = "input") => {
    const field = item(selector);
    field.value = value;
    field.dispatchEvent(new Event(event, { bubbles: true }));
  };
  const submit = async () => {
    await wait(() => enable("#network-submit"), "Validation disponible");
    enable("#network-submit").focus();
    enable("#network-submit").click();
  };
  const close = async () => {
    enable("#network-cancel").click();
    // The close event re-enables repository controls after dialog.open changes.
    await wait(() => !dialogOpen() && enable("#open-repository"), "Dialogue fermé et commandes disponibles");
  };
  const openRemote = async (op, remote = "origin") => {
    await wait(() => enable("#" + op + "-branch"), op + " disponible");
    enable("#" + op + "-branch").click();
    await wait(() => dialogOpen() && enable("#network-submit"), "Remotes chargés pour " + op);
    setField("#network-remote", remote, "change");
    assert(item("#network-branch").value === "main", "La branche distante est main");
    assert(item("#network-url").textContent === (remote === "origin" ? privateUrl : blockedUrl),
      "L’URL confirmée correspond au dépôt distant choisi");
  };
  const openClone = async (source, destination, fromWelcome = false) => {
    const selector = fromWelcome ? "#clone-repository" : "#clone-repository-open";
    await wait(() => enable(selector), "Clonage disponible");
    enable(selector).click();
    await wait(dialogOpen, "Formulaire de clonage ouvert");
    setField("#clone-source", source);
    assert(item("#clone-name").value === new URL(source).pathname.slice(1).replace(/\.git$/, ""), "Nom de dossier proposé depuis l’URL");
    if (welcome) {
      item("#choose-clone-parent").click();
      await wait(() => item("#clone-parent").value, "Dossier parent renvoyé par le bridge");
      assert(item("#clone-parent").value === parent, "Le sélecteur renvoie le bon dossier parent");
    } else {
      setField("#clone-parent", parent);
    }
    setField("#clone-name", destination);
    assert(item("#clone-destination").textContent === parent + "/" + destination, "La destination du clone est affichée");
  };
  const failure = async (step, pattern) => {
    await submit();
    await wait(() => dialogOpen() && errorNote(), "Le dialogue indique l’échec " + step);
    assert(pattern.test(errorNote()), "Motif inattendu pour " + step + " · " + errorNote());
    await check(step);
  };
  const success = async (step, pattern) => {
    await submit();
    await wait(() => !dialogOpen() && pattern.test(status() ?? ""), "Confirmation " + step);
    await check(step);
  };

  const denied = /accès|refus|403|forbidden|autoris|access denied/i;
  const divergence = /fast.forward|diverg|fetch first|commits absents|rejet/i;
  if (!welcome) await wait(() => item("#repo-name")?.textContent === localName, "Dépôt natif ouvert");
  await openClone(blockedUrl, copyName, welcome);
  await failure("clone-denied", denied);
  await capture("network-clone-denied");
  await close();
  if (welcome) enable("#welcome-open").click();
  await wait(() => item("#repo-name")?.textContent === localName, "Dépôt Git ouvert");

  await openRemote("push");
  assert(item("#push-set-upstream").checked, "La première publication propose le suivi de branche");
  await capture("network-push");
  await close();
  await check("push-canceled");
  await openRemote("push");
  await success("push-published", /push|publi/i);

  await openRemote("push");
  assert(!item("#push-set-upstream").checked, "La branche publiée possède déjà un suivi");
  await failure("push-not-fast-forward", divergence);
  await close();
  await openRemote("push", "blocked");
  await failure("push-denied", denied);
  await close();
  await openRemote("pull", "blocked");
  await failure("pull-denied", denied);
  await close();

  await openRemote("pull");
  await capture("network-pull");
  await success("pull-fast-forward", /pull|fast.forward|mise à jour|branche locale avancée/i);
  await wait(() => enable("#refresh-repository"), "Actualisation disponible après le pull");
  enable("#refresh-repository").click();
  await wait(() => graphHas("Divergence locale"), "Actualisation après le commit local de la fixture");
  await openRemote("pull");
  await failure("pull-diverged", divergence);
  await capture("network-pull-diverged");
  await close();
  await openRemote("pull");
  await failure("pull-dirty", /copie de travail|modification|propres?/i);
  await close();

  await openClone(privateUrl, copyName);
  await capture("network-clone");
  await success("clone-private", /cloné|clonage/i);
  await wait(() => item("#repo-name")?.textContent === copyName && graphHas("Divergence distante"),
  "Le clone privé est ouvert avec son dernier commit");
  await capture("network-cloned");

  await openClone(publicUrl, publicCopyName);
  await success("clone-public", /cloné|clonage/i);
  await wait(() => item("#repo-name")?.textContent === publicCopyName && graphHas("Divergence distante"),
    "Le clone public anonyme est ouvert avec son dernier commit");
};
