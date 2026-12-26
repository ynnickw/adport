exports.AdportApi = class AdportApi {
  name = "adportApi";
  displayName = "Adport project key";
  properties = [
    {
      displayName: "Read-only API Key",
      name: "apiKey",
      type: "string",
      typeOptions: { password: true },
      default: "",
      required: true,
    },
  ];
  authenticate = {
    type: "generic",
    properties: {
      headers: { Authorization: "=Bearer {{$credentials.apiKey}}" },
    },
  };
  test = {
    request: {
      baseURL: "https://app.adport.dev",
      url: "/api/v1/accounts",
      method: "GET",
    },
  };
};
