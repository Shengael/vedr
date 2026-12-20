globalThis.vedrRewriteScenario = async (capture, unchanged = () => {}, dirty = false) => {
  const button = (selector, root = document) => root.querySelector(selector);
  const rows = () => [...document.querySelectorAll("[data-commit]")];
  const row = (subject) => rows().find((item) => button(".message", item)?.textContent === subject);
  const head = () => button('.commit:has(.head[data-local-branch="rewrite-target"])');
  const steps = () => [...document.querySelectorAll("[data-rewrite-step]")];
  const notice = () => button("#notice:not([hidden])")?.textContent || "";
  const check = (condition, label) => {
    if (!condition) throw Error(label + " · " + notice());
  };
  const wait = async (condition, label) => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw Error([label, notice(), head()?.textContent, button("#rewrite-apply")?.textContent].filter(Boolean).join(" · "));
  };
  const click = (selector, root = document) => {
    const element = button(selector, root);
    check(element && !element.disabled, "Commande disponible " + selector);
    element.click();
  };
  const command = async (name) => {
    await wait(() => button("#rewrite-menu-button:enabled"), "Menu des opérations disponible");
    click("#rewrite-menu-button");
    await wait(() => button("#rewrite-" + name + ":enabled"), "Commande de réécriture " + name);
    click("#rewrite-" + name);
  };
  const choose = (subject) => {
    const commit = row(subject);
    check(commit, "Commit visible " + subject);
    commit.click();
  };
  const confirm = async () => {
    await wait(() => button("[data-rewrite-confirm]:enabled"), "Confirmation de la réécriture");
    click("[data-rewrite-confirm]");
  };
  const apply = async () => {
    click("#rewrite-apply");
    await confirm();
  };
  const value = (element, next, event) => {
    element.value = next;
    check(element.value === next, "Valeur de l’éditeur " + next);
    element.dispatchEvent(new Event(event, { bubbles: true }));
  };
  const subject = (step) => step.textContent;
  const kind = (index, action) => value(button("[data-rewrite-kind]", steps()[index]), action, "change");
  const headId = () => head()?.dataset.commit;
  const cleanAt = (id) => headId() === id && !button('[data-commit="wip"]');

  await wait(() => head() && row("Provoque un conflit"), "Dépôt de réécriture chargé");
  const initial = headId();
  if (dirty) {
    await wait(() => button('[data-commit="wip"]'), "Modifications locales affichées");
    await command("cherry");
    choose("Apporte bravo");
    await apply();
    await wait(() => notice().includes("La branche contient des modifications"),
      "Réécriture refusée sur un arbre de travail sale");
    check(headId() === initial && button('[data-commit="wip"]'), "HEAD et WIP conservés");
    return { initial };
  }

  await command("cherry");
  choose("Apporte bravo");
  choose("Provoque un conflit");
  await apply();
  await wait(() => ["Échec de l’opération", "Conflit Git", "shared.txt", "La branche n’a pas changé"]
    .every((detail) => notice().includes(detail)), "Le second cherry-pick indique le fichier en conflit et préserve la branche");
  check(cleanAt(initial), "Un conflit doit préserver l’état initial");
  await unchanged();
  if (button("#rewrite-cancel:enabled")?.getClientRects().length) click("#rewrite-cancel");

  await command("cherry");
  choose("Apporte alpha");
  choose("Apporte bravo");
  click("[data-rewrite-up]", steps()[1]);
  check(steps().length === 2 && subject(steps()[0]).includes("Apporte bravo") &&
    subject(steps()[1]).includes("Apporte alpha"), "Réordonnancement des cherry-picks");
  await capture("rewrite-cherry");
  click("#rewrite-apply");
  await wait(() => button("#rewrite-dialog").open, "Confirmation affichée avant annulation");
  click('#rewrite-dialog [value="cancel"]');
  check(!button("#rewrite-dialog").open && steps().length === 2 && cleanAt(initial),
    "Annuler la confirmation préserve HEAD et le plan");
  await unchanged();
  await apply();
  await wait(() => headId() !== initial && head() === row("Apporte alpha"), "Cherry-picks appliqués dans l’ordre");
  const cherry = headId();
  check(cleanAt(cherry), "L’arbre de travail reste propre après le cherry-pick");

  choose("Référence de départ");
  await command("rebase");
  await wait(() => steps().length === 5, "Plan de rebase depuis le commit exclu");
  check(["Intitulé initial", "Étape à conserver", "Étape à retirer", "Apporte bravo", "Apporte alpha"]
    .every((title, index) => subject(steps()[index]).includes(title)), "Plan du plus ancien au plus récent");
  const onto = button("#rewrite-onto");
  const ontoOption = [...onto.options].find((option) => option.textContent.includes("rewrite-onto"));
  check(ontoOption, "Nouvelle base disponible");
  value(onto, ontoOption.value, "change");
  click("[data-rewrite-up]", steps()[1]);
  check(subject(steps()[0]).includes("Étape à conserver"), "Réordonnancement du plan");
  kind(1, "reword");
  value(button("[data-rewrite-message]", steps()[1]), "Intitulé réécrit\n\nDétail conservé.", "input");
  kind(2, "drop");
  kind(3, "squash");
  kind(4, "fixup");
  await capture("rewrite-rebase");
  await apply();
  await wait(() => headId() !== cherry && head() === row("Intitulé réécrit"), "Rebase et nouveau résultat affichés");
  const rebased = headId();
  check(cleanAt(rebased), "L’arbre de travail reste propre après le rebase");

  for (const [action, expected] of [["undo", cherry], ["undo", initial], ["redo", cherry], ["redo", rebased]]) {
    await command(action);
    await confirm();
    await wait(() => cleanAt(expected), action + " restaure exactement " + expected);
  }
  await capture("rewrite-finished");
  return { initial, cherry, rebased };
};
