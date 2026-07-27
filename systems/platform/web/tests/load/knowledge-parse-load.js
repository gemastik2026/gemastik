import { check } from "k6";

export const options = {
  vus: 1,
  iterations: 1,
};

export default function () {
  check(true, { "test structure works": (v) => v === true });
}
