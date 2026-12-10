const name = "safe_subscription_labels";
const cookiePath = "/api/preprod/";

export function providerLabelSession(cookie = "") {
  const match = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(name + "="));
  return match?.slice(name.length + 1);
}

export function providerLabelCookie(session, secure) {
  return name + "=" + (session ?? "") + "; Path=" + cookiePath
    + "; Max-Age=" + (session ? 3600 : 0) + "; HttpOnly; SameSite=Strict" + (secure ? "; Secure" : "");
}
