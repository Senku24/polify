import { loadEnv } from "@polify/config";
import { createApp } from "./app";

const env = loadEnv();
const app = createApp();
app.listen(env.API_PORT, () => {
  console.log(JSON.stringify({ level: "info", msg: "api listening", port: env.API_PORT }));
});
