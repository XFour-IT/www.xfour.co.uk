---
title: "Who owns your Dynamics 365 environment? The question to ask any partner"
description: "Who controls your Dynamics 365 environment, your data and your admin access? Five questions to ask any partner before you sign."
publishDate: 2027-01-01
author: ben-lewis
track: dynamics-365
draft: false
---

Most businesses ask a Dynamics 365 partner about price, timeline and experience. Few ask the question that matters most when things go wrong: **who owns the environment?**

By "environment" we mean the place where your Dynamics 365 system lives: your data, your set-up, your custom changes and the admin keys to all of it. If your partner holds those keys and you do not, changing partner later becomes slow, costly or, in the worst case, impossible without starting again.

The short answer should always be: **you do.** This post explains what that means in practice and gives you five questions to ask before you sign.

## Where a Dynamics 365 environment lives

Every Dynamics 365 environment sits inside a Microsoft tenant. A tenant is your organisation's own space in Microsoft's cloud. It is the same tenant that holds your Microsoft 365 users and email, and it is managed through Microsoft Entra ID.

Microsoft is clear on this. Its Power Platform documentation says that each environment "is created under a Microsoft Entra tenant, and its resources can only be accessed by users within that tenant." Dynamics 365 Sales and Customer Service run in this kind of environment. Business Central environments also sit in a tenant, and are managed from the Business Central admin centre.

So the first question is simple: **whose tenant is it in?**

If the environment is in your tenant, you hold the master keys. Your own administrators can see it, manage it and decide who else gets in.

If it is in your partner's tenant, your partner holds the master keys. You are a guest in their system, and your data sits under their control.

## How a good partner gets access

A partner does not need to own your tenant to do their job. Microsoft has a standard way for partners to work in your environment: **granular delegated admin privileges**, or GDAP.

With GDAP, you approve the access. Microsoft's guidance says that customers "must explicitly grant the least-privileged access to their partners." In plain English: the partner asks for named admin roles. You see the list before you approve it, and they get no more than that. You can remove a role later.

GDAP access has an end date. Microsoft does not allow a permanent GDAP relationship, and the longest term is two years. There is one catch. With auto-extend on, the relationship renews by six months at a time until someone ends it or turns auto-extend off, and the partner does not need your consent to turn it on. Ask your partner if it is on. Your global administrators get an email if the relationship is ended.

For Business Central, you have more control again. A setting called **Partner access** in the Business Central admin centre lets your own global administrators allow all partners, allow only named partners, or turn partner access off. Only your internal global administrators can change it. When a partner's admins sign in, Business Central creates a user for them, so you can see what they did through the change log.

This is the set-up to look for. The partner works in your house, with a key you gave them, and you can take the key back.

## What happens if you change partner

If the environment is in your tenant, changing partner is mostly paperwork.

You end the GDAP relationship with the old partner. Microsoft's FAQ confirms that when a customer removes the roles or ends the relationship, the partner's people "lose access to that customer." You then approve a new relationship with the new partner. Your data, set-up and users stay where they are.

There are two details to tidy up. Microsoft notes that ending GDAP does not end a separate reseller relationship. A partner who sells you licences can still manage those subscriptions until you move them. Also, for Business Central, Microsoft advises you to check the Partner access setting and other admin settings after you change partner, so that old access is not switched back on later.

If the environment is in the partner's tenant, it is harder. Microsoft can move an environment from one tenant to another, but an administrator of the tenant it is in now must start the move. For Business Central, only an internal administrator of that tenant can do it. You depend on the old partner to do that, at the time when you are leaving them.

## What about your data?

Microsoft's Trust Center says it uses customer data "only to provide the services we have agreed upon." Microsoft's Data Protection Addendum puts it in contract terms: "Customer retains all right, title and interest in and to Customer Data." The Trust Center also says you can access your data at any time.

You also have ways to take a full copy of your business data. For Business Central, an administrator can export the database of an environment as a BACPAC file to your own Azure storage. This can be done up to 10 times per environment each month, if you have a paid Business Central subscription. Internal administrators can do this, so you do not need your partner to do it for you.

When a paid subscription ends, Microsoft keeps customer data in a limited-function account for 90 days so that you can extract it, then deletes it. Do not plan on that window. Take your export while the subscription is still active.

## The part Microsoft does not cover: your custom work

Tenants, access and data are Microsoft's rules. The custom work your partner builds for you is a contract question.

Most Dynamics 365 projects add something: extensions, reports, integrations, workflows. Ask who owns that work when the project ends. Ask where the source code is kept. A good answer is that the code is in a repository you own, or that you get a full copy at each release. A weak answer is that it stays with the partner and you get a licence to use it.

This matters most when you change partner. A new partner can only support what they can see.

## Five questions to ask any Dynamics 365 partner

Before you sign, ask:

1. **Whose Microsoft tenant will our environment be in?** The answer should be "yours".
2. **How will you get admin access?** Look for GDAP, with only the roles they need, approved by you.
3. **Who on our side will be a global administrator?** At least one person in your business should hold this role. It should not be only the partner.
4. **Who owns the custom code and where is it kept?** Get the answer in the contract.
5. **If we leave, what do we get and how long does it take?** A good partner will have a clear answer.

None of these questions are awkward for a good partner. If one of them is, that tells you something.

## How we work at XFour

We build in your tenant. You hold the global admin role. We ask for the access we need through GDAP, and you can see and remove it at any time. We think that is how it should be: you should stay with a partner because the work is good, not because leaving is hard.

XFour is a Microsoft Partner, and we work with businesses anywhere in the UK. In a 30-minute scoping call, you tell us what you run today and what you want to fix. We tell you how we would set it up, and who would hold which keys. The call costs nothing.

[Book a 30-minute scoping call](https://bookings.cloud.microsoft/bookwithme/user/f88c86d426534c27b206669a47304f11@xfour.co.uk/meetingtype/njvB-bvc7kqemKescI1BCg2?anonymous&ismsaljsauthenabled&ep=mcard)
