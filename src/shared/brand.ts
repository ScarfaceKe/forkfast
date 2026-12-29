// Central brand configuration. Every user-facing surface should read the
// platform name and identity from here instead of hard-coding it again.
export const BRAND = {
  name: 'My Restaurant',
  domain: 'https://myrestaurant.cc.cd',
  email: 'hello@myrestaurant.cc.cd',
  title: 'My Restaurant: professional websites for food businesses',
  description:
    'My Restaurant builds professional restaurant websites with online ordering systems for food businesses in Kenya.',
} as const
